import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { incrementQueryCount } from '../common/context/request-context.js';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor(configService: ConfigService) {
    const databaseUrl = configService.get<string>('database.url');
    const logQueries =
      configService.get<boolean>('database.logQueries') ?? false;

    super({
      datasources: {
        db: {
          url: databaseUrl,
        },
      },
      log: logQueries
        ? [
            { emit: 'event', level: 'query' },
            { emit: 'stdout', level: 'warn' },
            { emit: 'stdout', level: 'error' },
          ]
        : [
            { emit: 'stdout', level: 'warn' },
            { emit: 'stdout', level: 'error' },
          ],
    });

    if (logQueries) {
      // @ts-expect-error Prisma event typing requires generic configuration when subclassing
      this.$on('query', (event: Prisma.QueryEvent) => {
        this.logger.debug(`Query: ${event.query}`);
        this.logger.debug(`Duration: ${event.duration}ms`);
      });
    }

    // Dùng $extends giữ nguyên ngữ cảnh AsyncLocalStorage cho từng HTTP request để đếm X-Query-Count
    const extended = this.$extends({
      query: {
        $allOperations({ args, query }) {
          incrementQueryCount();
          return query(args);
        },
      },
    });

    return new Proxy(this, {
      get: (target, prop) => {
        if (
          prop === 'onModuleInit' ||
          prop === 'onModuleDestroy' ||
          prop === 'logger'
        ) {
          const own = Reflect.get(target, prop, target);
          return typeof own === 'function' ? own.bind(target) : own;
        }
        const value = Reflect.get(extended, prop, extended);
        return typeof value === 'function' ? value.bind(extended) : value;
      },
    }) as this;
  }

  async onModuleInit(): Promise<void> {
    this.logger.log('Connecting to PostgreSQL database...');
    try {
      await this.$connect();
      await this.$queryRaw`SELECT 1`;
      this.logger.log('Connected to PostgreSQL database successfully');
    } catch (error) {
      this.logger.error('Failed to connect to PostgreSQL database', error);
      throw error;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
    this.logger.log('Disconnected from PostgreSQL database');
  }
}
