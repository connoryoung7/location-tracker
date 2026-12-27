import { describe } from 'bun:test';
import { describeAreaRepositoryContract } from '@/repository/area-repository/area-repository.contract.ts';
import { openPostgresBackend } from '@/test/repository-backends.ts';
import { postgresTestUrl } from '@/test/services.ts';

// Use a dedicated throwaway database: this suite clears its tables.
describe.skipIf(!postgresTestUrl)('Postgres', () => {
  describeAreaRepositoryContract('Postgres', () => openPostgresBackend(postgresTestUrl!));
});
