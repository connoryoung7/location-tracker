import { describe } from 'bun:test';
import { describeRouteRuleRepositoryContract } from '@/repository/route-rule-repository/route-rule-repository.contract.ts';
import { openPostgresBackend } from '@/test/repository-backends.ts';
import { postgresTestUrl } from '@/test/services.ts';

// Use a dedicated throwaway database: this suite clears the route rule tables.
describe.skipIf(!postgresTestUrl)('Postgres', () => {
  describeRouteRuleRepositoryContract('Postgres', () => openPostgresBackend(postgresTestUrl!));
});
