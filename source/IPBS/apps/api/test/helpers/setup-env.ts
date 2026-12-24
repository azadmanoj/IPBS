import { assertTestDatabase, TEST_ENV } from './test-env';

Object.assign(process.env, TEST_ENV);
assertTestDatabase(process.env.DATABASE_URL);
