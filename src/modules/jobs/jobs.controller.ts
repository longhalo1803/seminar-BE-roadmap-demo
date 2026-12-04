import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import {
  type AuthenticatedUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { ExportTasksDto } from './dto/export-tasks.dto.js';
import { JobsService } from './jobs.service.js';

@ApiTags('Jobs')
@ApiBearerAuth()
@Controller()
export class JobsController {
  constructor(private readonly jobsService: JobsService) {}

  @Roles(Role.ADMIN, Role.MANAGER)
  @Post('tasks/export')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary:
      'Tạo Background Job xuất CSV danh sách task (chỉ ADMIN, MANAGER; trả ngay 202 Accepted)',
  })
  exportTasks(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ExportTasksDto,
  ) {
    return this.jobsService.enqueueTaskExport(user, dto);
  }

  @Get('jobs/:id')
  @ApiOperation({
    summary: 'Kiểm tra tiến độ và kết quả job xuất file CSV (chủ job hoặc ADMIN)',
  })
  getJobStatus(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.jobsService.getJobStatus(id, user);
  }
}
