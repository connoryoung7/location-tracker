import { describeRouteRuleRepositoryContract } from '@/repository/route-rule-repository/route-rule-repository.contract.ts';
import { openSqliteBackend } from '@/test/repository-backends.ts';

describeRouteRuleRepositoryContract('SQLite', openSqliteBackend);
