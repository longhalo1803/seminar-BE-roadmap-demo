import { PrismaClient, Role, TaskPriority, TaskStatus } from '@prisma/client';
import bcrypt from 'bcrypt';

const prisma = new PrismaClient();

const TASK_BATCH_SIZE = 5_000;
const TOTAL_TASKS = 500_000;
const PROJECT_ONE_TASKS = 150_000;
const LOG_TASK_BATCH_SIZE = 5_000;

const PRIORITIES: TaskPriority[] = [
  TaskPriority.LOW,
  TaskPriority.MEDIUM,
  TaskPriority.HIGH,
];
const STATUSES: TaskStatus[] = [
  TaskStatus.TODO,
  TaskStatus.IN_PROGRESS,
  TaskStatus.DONE,
];

async function main(): Promise<void> {
  const startTime = Date.now();

  const existingTaskCount = await prisma.task.count();
  if (existingTaskCount >= TOTAL_TASKS) {
    console.log(
      `Seed skipped: tasks table already has ${existingTaskCount} records.`,
    );
    return;
  }

  console.log('Cleaning existing data before seeding...');
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE task_logs, tasks, projects, refresh_tokens, users RESTART IDENTITY CASCADE',
  );

  console.log('Hashing demo password once...');
  const passwordHash = await bcrypt.hash('TaskFlow@123', 10);

  // 1. Seed 53 users (3 fixed demo roles + 50 filler members)
  const usersData: Array<{
    email: string;
    passwordHash: string;
    fullName: string;
    role: Role;
  }> = [
    {
      email: 'admin@taskflow.local',
      passwordHash,
      fullName: 'TaskFlow Admin',
      role: Role.ADMIN,
    },
    {
      email: 'manager@taskflow.local',
      passwordHash,
      fullName: 'TaskFlow Manager',
      role: Role.MANAGER,
    },
    {
      email: 'member@taskflow.local',
      passwordHash,
      fullName: 'TaskFlow Member',
      role: Role.MEMBER,
    },
  ];

  for (let i = 1; i <= 50; i++) {
    usersData.push({
      email: `member${i}@taskflow.local`,
      passwordHash,
      fullName: `Member ${i}`,
      role: Role.MEMBER,
    });
  }

  await prisma.user.createMany({ data: usersData });

  const allUsers = await prisma.user.findMany({
    select: { id: true, email: true, role: true },
    orderBy: { id: 'asc' },
  });

  const adminUser = allUsers.find((u) => u.email === 'admin@taskflow.local')!;
  const managerUser = allUsers.find(
    (u) => u.email === 'manager@taskflow.local',
  )!;
  const memberIds = allUsers
    .filter((u) => u.role === Role.MEMBER)
    .map((u) => u.id);

  // 2. Seed 20 projects (Project #1 owned by manager@taskflow.local)
  const projectsData = Array.from({ length: 20 }, (_, idx) => ({
    name:
      idx === 0
        ? 'Core Platform Migration'
        : `Backend Initiative ${idx + 1}`,
    description:
      idx === 0
        ? 'Primary benchmark project holding 150,000 tasks'
        : `Sample project #${idx + 1} for TaskFlow seminar`,
    ownerId: idx % 2 === 0 ? managerUser.id : adminUser.id,
  }));

  await prisma.project.createMany({ data: projectsData });

  const projects = await prisma.project.findMany({
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  const projectIds = projects.map((p) => p.id);
  const firstProjectId = projectIds[0];
  const otherProjectIds = projectIds.slice(1);

  // 3. Seed 500,000 tasks in batches
  console.log(`Seeding ${TOTAL_TASKS.toLocaleString()} tasks...`);
  const baseTimestamp = Date.now();

  for (let offset = 0; offset < TOTAL_TASKS; offset += TASK_BATCH_SIZE) {
    const batch = [];
    const currentBatchLimit = Math.min(TASK_BATCH_SIZE, TOTAL_TASKS - offset);

    for (let i = 0; i < currentBatchLimit; i++) {
      const globalIndex = offset + i;
      const projectId =
        globalIndex < PROJECT_ONE_TASKS
          ? firstProjectId
          : otherProjectIds[globalIndex % otherProjectIds.length];
      const assigneeId = memberIds[globalIndex % memberIds.length];
      const priority = PRIORITIES[globalIndex % PRIORITIES.length];
      const status = STATUSES[globalIndex % STATUSES.length];
      const createdAt = new Date(baseTimestamp - globalIndex * 60_000);
      const deadline = new Date(createdAt.getTime() + 7 * 24 * 3600 * 1000);

      batch.push({
        projectId,
        assigneeId,
        title: `Task #${globalIndex + 1} - Optimize flow`,
        description: `Generated benchmark task ${globalIndex + 1}`,
        priority,
        status,
        deadline,
        createdAt,
        updatedAt: createdAt,
      });
    }

    await prisma.task.createMany({ data: batch });

    const inserted = offset + currentBatchLimit;
    if (inserted % 50_000 === 0) {
      console.log(`Inserted ${inserted.toLocaleString()} / ${TOTAL_TASKS.toLocaleString()} tasks`);
    }
  }

  // Đồng bộ cột task_count ban đầu cho các dự án (phục vụ Demo Lost Update)
  await prisma.$executeRawUnsafe(`
    UPDATE projects p
    SET task_count = COALESCE((SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id), 0)
  `);

  // 4. Seed 1,000,000 task_logs (2 logs per task)
  console.log('Seeding 1,000,000 task_logs...');
  const bounds = await prisma.task.aggregate({
    _min: { id: true },
    _max: { id: true },
  });
  const minTaskId = bounds._min.id ?? 1;
  const maxTaskId = bounds._max.id ?? TOTAL_TASKS;
  const changerIds = [adminUser.id, managerUser.id];
  let totalLogsInserted = 0;

  for (
    let startId = minTaskId;
    startId <= maxTaskId;
    startId += LOG_TASK_BATCH_SIZE
  ) {
    const endId = Math.min(startId + LOG_TASK_BATCH_SIZE - 1, maxTaskId);
    const taskSlice = await prisma.task.findMany({
      where: { id: { gte: startId, lte: endId } },
      select: { id: true, assigneeId: true, createdAt: true },
    });

    const logBatch = [];
    for (const task of taskSlice) {
      const changerId = task.assigneeId ?? changerIds[task.id % changerIds.length];
      logBatch.push(
        {
          taskId: task.id,
          changedById: changerId,
          oldStatus: TaskStatus.TODO,
          newStatus: TaskStatus.IN_PROGRESS,
          createdAt: new Date(task.createdAt.getTime() + 1_000),
        },
        {
          taskId: task.id,
          changedById: changerId,
          oldStatus: TaskStatus.IN_PROGRESS,
          newStatus: TaskStatus.DONE,
          createdAt: new Date(task.createdAt.getTime() + 2_000),
        },
      );
    }

    if (logBatch.length > 0) {
      await prisma.taskLog.createMany({ data: logBatch });
      totalLogsInserted += logBatch.length;
    }

    if (totalLogsInserted % 100_000 === 0) {
      console.log(`Inserted ${totalLogsInserted.toLocaleString()} / 1,000,000 task_logs`);
    }
  }

  const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(2);
  console.log(
    `Seeding completed in ${elapsedSec}s: 53 users, 20 projects, ${TOTAL_TASKS} tasks, ${totalLogsInserted} task_logs.`,
  );
}

main()
  .catch((error) => {
    console.error('Seed failed:', error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
