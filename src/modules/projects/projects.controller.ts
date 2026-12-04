import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import type { Response } from 'express';
import {
  type AuthenticatedUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import {
  CreateProjectDto,
  DemoIncrementDto,
  DemoPoolHoldDto,
  QueryProjectsDto,
} from './dto/project.dto.js';
import { ProjectsService } from './projects.service.js';

@ApiTags('Projects')
@ApiBearerAuth()
@Controller('projects')
export class ProjectsController {
  constructor(private readonly projectsService: ProjectsService) {}

  @Roles(Role.ADMIN, Role.MANAGER)
  @Post()
  @ApiOperation({ summary: 'Tạo dự án mới (chỉ ADMIN, MANAGER)' })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateProjectDto,
  ) {
    return this.projectsService.create(user.sub, dto);
  }

  @Get()
  @ApiOperation({
    summary:
      'Danh sách dự án kèm người quản lý và tổng số task (không N+1; thêm ?demoNPlus1=true để đối chứng)',
  })
  findAll(@Query() query: QueryProjectsDto) {
    return this.projectsService.findAllWithStats(query.demoNPlus1 === 'true');
  }

  @Get(':id/stats')
  @ApiOperation({
    summary: 'Thống kê số lượng task theo trạng thái của dự án (có Redis Cache)',
  })
  async getStats(
    @Param('id', ParseIntPipe) id: number,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { stats, cacheStatus } =
      await this.projectsService.getProjectStats(id);
    // Gắn header X-Cache để thấy ngay sự khác biệt HIT vs MISS khi demo
    res.setHeader('X-Cache', cacheStatus);
    return stats;
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Post(':id/demo-increment')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Demo bẫy Lost Update dưới READ COMMITTED (unsafe vs atomic increment vs SELECT FOR UPDATE)',
  })
  demoIncrement(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DemoIncrementDto,
  ) {
    return this.projectsService.demoIncrementTaskCount(id, dto);
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Post(':id/demo-pool-hold')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Demo Pitfall 04: Giữ Transaction lâu gọi tác vụ ngoài làm cạn Connection Pool (inside_tx vs outside_tx)',
  })
  demoPoolHold(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DemoPoolHoldDto,
  ) {
    return this.projectsService.demoPoolHold(id, dto);
  }
}
