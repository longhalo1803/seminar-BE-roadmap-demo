import { MODULE_METADATA } from '@nestjs/common/constants.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadJobsModuleWithEnv(flag?: string) {
  if (flag === undefined) {
    delete process.env.ENABLE_EMBEDDED_WORKER;
  } else {
    process.env.ENABLE_EMBEDDED_WORKER = flag;
  }
  vi.resetModules();

  const [{ JobsModule }, { JobsService }, { TaskExportProcessor }] =
    await Promise.all([
      import('./jobs.module.js'),
      import('./jobs.service.js'),
      import('./processors/task-export.processor.js'),
    ]);

  const providers = Reflect.getMetadata(
    MODULE_METADATA.PROVIDERS,
    JobsModule,
  ) as unknown[];

  return { providers, JobsService, TaskExportProcessor };
}

describe('JobsModule', () => {
  const originalFlag = process.env.ENABLE_EMBEDDED_WORKER;

  afterEach(() => {
    if (originalFlag === undefined) {
      delete process.env.ENABLE_EMBEDDED_WORKER;
    } else {
      process.env.ENABLE_EMBEDDED_WORKER = originalFlag;
    }
    vi.resetModules();
  });

  it('registers only JobsService when ENABLE_EMBEDDED_WORKER is unset', async () => {
    const { providers, JobsService, TaskExportProcessor } =
      await loadJobsModuleWithEnv(undefined);

    expect(providers).toContain(JobsService);
    expect(providers).not.toContain(TaskExportProcessor);
  });

  it('registers TaskExportProcessor when ENABLE_EMBEDDED_WORKER is true', async () => {
    const { providers, JobsService, TaskExportProcessor } =
      await loadJobsModuleWithEnv('true');

    expect(providers).toContain(JobsService);
    expect(providers).toContain(TaskExportProcessor);
  });
});
