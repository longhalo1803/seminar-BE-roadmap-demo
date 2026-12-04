import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import {
  type AuthenticatedUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import {
  CreateTaskDto,
  DemoExplainQueryDto,
  QueryTasksDto,
  UpdateTaskStatusDto,
} from './dto/task.dto.js';
import { TasksService } from './tasks.service.js';

@ApiTags('Tasks')
@ApiBearerAuth()
@Controller('tasks')
export class TasksController {
  constructor(private readonly tasksService: TasksService) {}

  @Roles(Role.ADMIN, Role.MANAGER)
  @Post()
  @ApiOperation({ summary: 'Tạo công việc mới (chỉ ADMIN, MANAGER)' })
  create(@Body() dto: CreateTaskDto) {
    return this.tasksService.create(dto);
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Get('demo-explain')
  @ApiOperation({
    summary:
      'Chạy EXPLAIN (ANALYZE, BUFFERS) thật so sánh bọc hàm DATE(created_at) làm mù Index vs lọc khoảng >= / <',
  })
  demoExplain(@Query() query: DemoExplainQueryDto) {
    return this.tasksService.demoExplain(query);
  }

  @Get()
  @ApiOperation({
    summary:
      'Danh sách công việc có lọc & phân trang sâu (Keyset Cursor mặc định, hỗ trợ mode=offset để đối chứng)',
  })
  findAll(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: QueryTasksDto,
  ) {
    return this.tasksService.findAll(user, query);
  }

  @Patch(':id/status')
  @ApiOperation({
    summary:
      'Đổi trạng thái công việc & ghi lịch sử task_logs trong cùng Transaction',
  })
  updateStatus(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateTaskStatusDto,
  ) {
    return this.tasksService.updateStatus(id, user, dto);
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Delete(':id')
  @ApiOperation({ summary: 'Xóa công việc (chỉ ADMIN, MANAGER)' })
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.tasksService.remove(id);
  }
}
