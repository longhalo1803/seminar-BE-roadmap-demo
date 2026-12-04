import {
  HttpStatus, // Enum mã HTTP status chuẩn của NestJS (404, 500, ...)
  Injectable, // Decorator đánh dấu class có thể inject qua DI container
  type OnModuleDestroy, // Interface lifecycle chạy hook khi module bị hủy/tắt app
  Optional, // Decorator cho phép dependency trong constructor có thể không tồn tại (undefined)
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config'; // Service đọc biến cấu hình từ env/configuration
import { PrismaClient, TaskStatus } from '@prisma/client'; // PrismaClient gốc để tạo client riêng và enum TaskStatus
import { ErrorCode } from '../../common/constants/error-codes.enum.js'; // Enum mã lỗi nghiệp vụ nội bộ
import { AppException } from '../../common/exceptions/app.exception.js'; // Custom exception chuẩn hóa response lỗi của app
import { PrismaService } from '../../database/prisma.service.js'; // Service wrapper kết nối DB chính của ứng dụng
import { RedisService } from '../../redis/redis.service.js'; // Service thao tác với Redis cache
import type { // Import thuần kiểu TypeScript (bị xóa khi compile sang JS)
  CreateProjectDto, // DTO tạo mới project
  DemoIncrementDto, // DTO cho demo Lost Update
  DemoPoolHoldDto, // DTO cho demo nghẽn Connection Pool
} from './dto/project.dto.js';

export interface ProjectStatsData { // Kiểu dữ liệu trả về cho thống kê project
  projectId: number; // ID của project
  total: number; // Tổng số task trong project
  byStatus: Record<TaskStatus, number>; // Map đếm số task theo từng trạng thái (TODO, IN_PROGRESS, DONE)
}

const STATS_CACHE_TTL_SECONDS = 60; // Thời gian sống (TTL) của cache thống kê trên Redis: 60 giây

@Injectable() // Đăng ký ProjectsService là NestJS provider
export class ProjectsService implements OnModuleDestroy { // Implement OnModuleDestroy để dọn dẹp kết nối khi shutdown
  private demoPoolPrisma: PrismaClient | null = null; // Lưu instance PrismaClient cô lập cho demo pool (lazy init)

  constructor(
    private readonly prisma: PrismaService, // Inject PrismaService dùng chung toàn app
    private readonly redisService: RedisService, // Inject RedisService để đọc/ghi/xóa cache
    @Optional() private readonly configService?: ConfigService, // Inject tùy chọn ConfigService (có thể vắng mặt khi unit test)
  ) {}

  async onModuleDestroy(): Promise<void> { // Lifecycle hook tự chạy khi NestJS đóng module
    if (this.demoPoolPrisma) { // Kiểm tra nếu client demo pool đã từng được khởi tạo
      await this.demoPoolPrisma.$disconnect(); // Đóng toàn bộ kết nối DB của client demo pool
      this.demoPoolPrisma = null; // Reset tham chiếu về null
    }
  }

  private getDemoMiniPoolClient(): PrismaClient { // Lấy hoặc tạo PrismaClient giới hạn pool nhỏ cho demo Pitfall 04
    if (this.demoPoolPrisma) return this.demoPoolPrisma; // Tái sử dụng instance đã tạo (singleton trong service)
    const baseUrl =
      this.configService?.get<string>('database.url') ?? // Ưu tiên lấy URL DB từ ConfigService
      process.env.DATABASE_URL; // Fallback sang biến môi trường DATABASE_URL nếu không có ConfigService
    if (!baseUrl) { // Chặn sớm nếu thiếu hoàn toàn chuỗi kết nối DB
      throw new AppException(
        ErrorCode.INTERNAL_SERVER_ERROR, // Mã lỗi nội bộ 500
        'Thiếu cấu hình DATABASE_URL cho demo pool', // Thông báo lỗi tiếng Việt
        HttpStatus.INTERNAL_SERVER_ERROR, // HTTP status 500
      );
    }
    const url = new URL(baseUrl); // Parse chuỗi DATABASE_URL thành object URL để sửa query params
    url.searchParams.set('connection_limit', '2'); // Ép pool của client này chỉ tối đa 2 kết nối đồng thời
    url.searchParams.set('pool_timeout', '1'); // Chỉ chờ tối đa 1 giây khi pool đầy, quá 1s bắn lỗi P2024
    this.demoPoolPrisma = new PrismaClient({ // Khởi tạo PrismaClient mới tách biệt với pool chính
      datasources: { db: { url: url.toString() } }, // Truyền URL đã gắn connection_limit=2 & pool_timeout=1
    });
    return this.demoPoolPrisma; // Trả về client demo pool vừa tạo
  }

  private buildStatsCacheKey(projectId: number): string { // Tạo key Redis thống nhất cho thống kê project
    return `taskflow:project:stats:${projectId}`; // Format key theo namespace: projectId
  }

  async create(ownerId: number, dto: CreateProjectDto) { // Tạo project mới gắn với user sở hữu
    return this.prisma.project.create({ // Chèn bản ghi mới vào bảng projects qua Prisma
      data: {
        name: dto.name, // Tên project từ request DTO
        description: dto.description, // Mô tả project từ request DTO
        ownerId, // ID người tạo (khóa ngoại tới bảng users)
      },
      include: { // Lấy kèm thông tin quan hệ owner sau khi tạo
        owner: {
          select: { id: true, fullName: true, email: true }, // Chỉ chọn 3 trường an toàn, bỏ mật khẩu/field nhạy cảm
        },
      },
    });
  }

  async findAllWithStats(simulateNPlus1 = false) { // Lấy danh sách project kèm thống kê; bật simulateNPlus1 để chạy bản lỗi
    if (simulateNPlus1) { // Nhánh đối chứng lỗi N+1 Query (1 + 2N câu SQL)
      const projects = await this.prisma.project.findMany({ // Query 1: lấy toàn bộ danh sách projects
        orderBy: { id: 'asc' }, // Sắp xếp tăng dần theo id
      });

      const items = []; // Mảng chứa kết quả lắp ghép thủ công
      for (const project of projects) { // Lặp qua từng project (N lần) -> gây N+1
        const owner = await this.prisma.user.findUnique({ // Query thêm N lần: lấy thông tin owner của từng project
          where: { id: project.ownerId }, // Lọc theo ownerId
          select: { id: true, fullName: true, email: true }, // Chỉ lấy id, fullName, email
        });
        const taskCount = await this.prisma.task.count({ // Query thêm N lần nữa: đếm số task của từng project
          where: { projectId: project.id }, // Lọc theo projectId
        });
        items.push({ // Đẩy object đã ghép vào mảng kết quả
          id: project.id, // ID project
          name: project.name, // Tên project
          description: project.description, // Mô tả project
          createdAt: project.createdAt, // Thời điểm tạo project
          owner, // Object owner vừa query riêng
          taskCount, // Số lượng task vừa đếm riêng
        });
      }

      return { // Trả về dữ liệu kèm metadata đếm số query ước tính
        data: items, // Danh sách project
        meta: {
          mode: 'n+1-demo', // Đánh dấu đang chạy chế độ demo lỗi N+1
          estimatedQueries: 1 + projects.length * 2, // Tổng số query: 1 (projects) + N (users) + N (tasks)
        },
      };
    }

    // Nhánh tối ưu: chỉ tốn đúng 2 câu SQL chạy song song bất kể có bao nhiêu project
    const [projects, taskCounts] = await Promise.all([ // Chạy song song 2 query độc lập
      this.prisma.project.findMany({ // Query 1: lấy tất cả projects kèm owner
        orderBy: { id: 'asc' }, // Sắp xếp theo id tăng dần
        include: { // Prisma tự gộp lấy owner (JOIN hoặc WHERE IN 1 lần)
          owner: {
            select: { id: true, fullName: true, email: true }, // Chỉ lấy thông tin public của owner
          },
        },
      }),
      this.prisma.task.groupBy({ // Query 2: gom nhóm bảng tasks theo projectId trên DB
        by: ['projectId'], // Gom nhóm theo cột projectId
        _count: { _all: true }, // Đếm tổng số dòng trong mỗi nhóm
      }),
    ]);

    const countByProjectId = new Map<number, number>( // Tạo Map O(1) ánh xạ projectId -> số lượng task
      taskCounts.map((row) => [row.projectId, row._count._all]), // Chuyển mảng groupBy thành cặp [key, value]
    );

    const items = projects.map((project) => ({ // Ghép dữ liệu trên RAM thay vì bắn query lặp
      id: project.id, // ID project
      name: project.name, // Tên project
      description: project.description, // Mô tả project
      createdAt: project.createdAt, // Ngày tạo project
      owner: project.owner, // Owner đã được include sẵn từ Query 1
      taskCount: countByProjectId.get(project.id) ?? 0, // Tra cứu số task từ Map; mặc định 0 nếu project chưa có task
    }));

    return { // Trả về kết quả tối ưu
      data: items, // Danh sách project kèm owner và taskCount
      meta: {
        mode: 'optimized', // Đánh dấu chế độ đã tối ưu
        estimatedQueries: 2, // Hằng số 2 câu SQL
      },
    };
  }

  async getProjectStats(projectId: number): Promise<{ // Thống kê task theo trạng thái dùng mô hình Cache-Aside
    stats: ProjectStatsData; // Dữ liệu thống kê
    cacheStatus: 'HIT' | 'MISS'; // Trạng thái cache để gắn header X-Cache
  }> {
    const cacheKey = this.buildStatsCacheKey(projectId); // Tạo key Redis cho projectId
    const cached = await this.redisService.getJson<ProjectStatsData>(cacheKey); // Bước 1: Đọc dữ liệu JSON từ Redis

    if (cached) { // Nếu Redis có sẵn dữ liệu
      return { stats: cached, cacheStatus: 'HIT' }; // Trả về ngay không cần chạm PostgreSQL
    }

    const project = await this.prisma.project.findUnique({ // Cache MISS: kiểm tra project có tồn tại trong DB không
      where: { id: projectId }, // Tìm theo khóa chính id
      select: { id: true }, // Chỉ lấy cột id cho nhẹ
    });

    if (!project) { // Nếu không tìm thấy project
      throw new AppException( // Ném lỗi 404
        ErrorCode.RESOURCE_NOT_FOUND, // Mã lỗi không tìm thấy tài nguyên
        `Không tìm thấy dự án #${projectId}`, // Thông báo chi tiết
        HttpStatus.NOT_FOUND, // HTTP status 404
      );
    }

    const grouped = await this.prisma.task.groupBy({ // Đếm số task của project gom theo từng status trên DB
      by: ['status'], // Gom nhóm theo cột status
      where: { projectId }, // Chỉ tính task thuộc projectId này
      _count: { _all: true }, // Đếm số lượng từng nhóm
    });

    const byStatus: Record<TaskStatus, number> = { // Khởi tạo object đếm đủ 3 trạng thái với giá trị 0
      [TaskStatus.TODO]: 0, // Số task TODO ban đầu = 0
      [TaskStatus.IN_PROGRESS]: 0, // Số task IN_PROGRESS ban đầu = 0
      [TaskStatus.DONE]: 0, // Số task DONE ban đầu = 0
    };

    let total = 0; // Biến tích lũy tổng số task
    for (const row of grouped) { // Duyệt từng nhóm trạng thái DB trả về
      byStatus[row.status] = row._count._all; // Gán số lượng vào đúng key trạng thái
      total += row._count._all; // Cộng dồn vào tổng số task
    }

    const stats: ProjectStatsData = { projectId, total, byStatus }; // Đóng gói object thống kê hoàn chỉnh
    await this.redisService.setJson(cacheKey, stats, STATS_CACHE_TTL_SECONDS); // Lưu vào Redis với TTL 60s

    return { stats, cacheStatus: 'MISS' }; // Trả kết quả về và báo cacheStatus là MISS
  }

  async invalidateProjectStatsCache(projectId: number): Promise<void> { // Xóa cache khi dữ liệu task thay đổi
    await this.redisService.del(this.buildStatsCacheKey(projectId)); // Xóa key Redis tương ứng của project
  }

  async demoIncrementTaskCount(projectId: number, dto: DemoIncrementDto) { // Demo Pitfall 03: Lost Update vs Atomic/Locking
    const sleep = (ms: number) => // Helper tạo độ trễ giả lập 2 request chạy đan xen nhau
      new Promise<void>((resolve) => setTimeout(resolve, ms));

    return this.prisma.$transaction(async (tx) => { // Mở transaction mặc định (READ COMMITTED trên Postgres)
      if (dto.mode === 'for_update') { // Nhánh sửa lỗi bằng Pessimistic Lock (SELECT ... FOR UPDATE)
        const rows = await tx.$queryRaw< // Chạy raw SQL vì Prisma chưa hỗ trợ cú pháp FOR UPDATE trực tiếp
          Array<{ id: number; task_count: number }> // Kiểu dữ liệu trả về của raw query
        >`SELECT id, task_count FROM projects WHERE id = ${projectId} FOR UPDATE`; // Khóa cứng dòng project đến khi commit

        if (rows.length === 0) { // Nếu không có dòng nào khớp projectId
          throw new AppException( // Ném lỗi 404 (đồng thời rollback TX)
            ErrorCode.RESOURCE_NOT_FOUND,
            `Không tìm thấy dự án #${projectId}`,
            HttpStatus.NOT_FOUND,
          );
        }

        const readBefore = rows[0].task_count; // Lấy giá trị task_count hiện tại (luồng khác phải chờ lock mới đọc được)
        if (dto.delayMs > 0) await sleep(dto.delayMs); // Giữ lock một lúc để kiểm chứng luồng 2 phải xếp hàng chờ

        const updated = await tx.project.update({ // Ghi giá trị mới vào DB
          where: { id: projectId }, // Cập nhật đúng project đang giữ lock
          data: { taskCount: readBefore + 1 }, // Tăng thêm 1 dựa trên giá trị đã được khóa an toàn
          select: { id: true, taskCount: true }, // Lấy lại id và taskCount sau update
        });

        return { // Trả về kết quả đối chứng
          projectId, // ID project
          mode: dto.mode, // Chế độ 'for_update'
          readBefore, // Giá trị đọc được trước khi cộng
          taskCountAfter: updated.taskCount, // Giá trị sau khi ghi
        };
      }

      const project = await tx.project.findUnique({ // Nhánh 'unsafe' hoặc 'atomic': đọc project bình thường (không khóa dòng)
        where: { id: projectId }, // Tìm theo id
        select: { id: true, taskCount: true }, // Chỉ lấy id và taskCount
      });

      if (!project) { // Nếu project không tồn tại
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          `Không tìm thấy dự án #${projectId}`,
          HttpStatus.NOT_FOUND,
        );
      }

      if (dto.delayMs > 0) await sleep(dto.delayMs); // Tạm dừng để tạo cửa sổ race condition giữa 2 request song song

      const updated = await tx.project.update({ // Cập nhật taskCount
        where: { id: projectId }, // Điều kiện đúng projectId
        data:
          dto.mode === 'atomic' // Nếu chọn chế độ atomic
            ? { taskCount: { increment: 1 } } // Sinh SQL `SET task_count = task_count + 1` nguyên tử tại DB -> không mất lượt
            : { taskCount: project.taskCount + 1 }, // Chế độ unsafe: ghi đè bằng số cũ đọc trong JS -> gây Lost Update
        select: { id: true, taskCount: true }, // Trả về id và taskCount mới
      });

      return { // Trả về kết quả để demo so sánh
        projectId, // ID project
        mode: dto.mode, // 'atomic' hoặc 'unsafe'
        readBefore: project.taskCount, // Giá trị đọc ban đầu (cả 2 req unsafe sẽ thấy cùng 1 số)
        taskCountAfter: updated.taskCount, // Giá trị sau update
      };
    });
  }

  async demoPoolHold(projectId: number, dto: DemoPoolHoldDto) { // Demo Pitfall 04: Giữ TX lâu làm cạn Connection Pool
    const sleep = (ms: number) => // Helper giả lập tác vụ mạng chậm (gọi API ngoài / gửi mail)
      new Promise<void>((resolve) => setTimeout(resolve, ms));
    const startedAt = Date.now(); // Mốc thời gian bắt đầu toàn bộ request
    const poolClient = this.getDemoMiniPoolClient(); // Lấy client có connection_limit=2 và pool_timeout=1s

    if (dto.mode === 'inside_tx') { // Nhánh SAI: đặt tác vụ chậm BÊN TRONG $transaction
      const txStart = Date.now(); // Mốc bắt đầu giữ kết nối DB
      const project = await poolClient.$transaction( // Mượn 1 kết nối từ mini-pool (tối đa 2)
        async (tx) => {
          const found = await tx.project.findUnique({ // Đọc project trong TX
            where: { id: projectId }, // Lọc theo id
            select: { id: true, name: true }, // Lấy id và tên
          });
          if (!found) { // Nếu không thấy project thì ném 404
            throw new AppException(
              ErrorCode.RESOURCE_NOT_FOUND,
              `Không tìm thấy dự án #${projectId}`,
              HttpStatus.NOT_FOUND,
            );
          }
          await sleep(dto.delayMs); // Ngủ NGAY TRONG TX -> giữ chết kết nối pool suốt delayMs (request thứ 3 sẽ nổ P2024/503)
          return found; // Trả dữ liệu để kết thúc callback và commit
        },
        { maxWait: 1000, timeout: 5000 }, // Chờ vào TX tối đa 1s; TX chạy quá 5s sẽ tự hủy
      );

      return { // Trả về thông số đo đạc
        projectId: project.id, // ID project
        projectName: project.name, // Tên project
        mode: dto.mode, // 'inside_tx'
        poolLimit: 2, // Giới hạn pool demo
        poolTimeoutSec: 1, // Pool timeout 1s
        dbHoldMs: Date.now() - txStart, // Thời gian chiếm giữ kết nối DB (bị cộng thêm cả delayMs)
        totalMs: Date.now() - startedAt, // Tổng thời gian xử lý request
      };
    }

    // Nhánh ĐÚNG ('outside_tx'): chỉ chạy DB trong TX rồi commit ngay
    const txStart = Date.now(); // Mốc bắt đầu giữ kết nối DB
    const project = await poolClient.$transaction( // Mượn kết nối từ mini-pool
      async (tx) => {
        const found = await tx.project.findUnique({ // Đọc project thật nhanh
          where: { id: projectId }, // Lọc theo id
          select: { id: true, name: true }, // Chỉ lấy id và name
        });
        if (!found) { // Không thấy thì ném 404
          throw new AppException(
            ErrorCode.RESOURCE_NOT_FOUND,
            `Không tìm thấy dự án #${projectId}`,
            HttpStatus.NOT_FOUND,
          );
        }
        return found; // Thoát callback để Prisma COMMIT và trả kết nối về pool ngay lập tức
      },
      { maxWait: 1000, timeout: 5000 }, // Cấu hình timeout cho transaction
    );
    const dbHoldMs = Date.now() - txStart; // Thời gian giữ DB chỉ vài ms

    await sleep(dto.delayMs); // Chạy tác vụ chậm SAU KHI đã nhả kết nối DB về pool -> 3 request song song đều pass

    return { // Trả về thông số đo đạc để so sánh với inside_tx
      projectId: project.id, // ID project
      projectName: project.name, // Tên project
      mode: dto.mode, // 'outside_tx'
      poolLimit: 2, // Giới hạn pool demo
      poolTimeoutSec: 1, // Pool timeout 1s
      dbHoldMs, // Thời gian giữ DB cực ngắn
      totalMs: Date.now() - startedAt, // Tổng thời gian request (vẫn gồm delayMs nhưng không làm nghẽn pool)
    };
  }
}