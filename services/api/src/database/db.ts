import pkg from 'pg';
const { Pool } = pkg;

// Parse DATABASE_URL if provided, otherwise use individual env vars
const getDatabaseConfig = () => {
  if (process.env.DATABASE_URL) {
    console.log('📊 Using DATABASE_URL for database connection');
    return {
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
    };
  }
  
  console.log('📊 Using individual DB env vars for database connection');
  return {
    host: process.env.DB_HOST || 'db',
    port: parseInt(process.env.DB_PORT || '5432'),
    database: process.env.DB_NAME || 'nba_stats',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'postgres',
  };
};

const config = getDatabaseConfig();
console.log('📊 Database config:', { ...config, connectionString: config.connectionString ? '[REDACTED]' : undefined });

const pool = new Pool({
  ...config,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
  // A query that gets no answer (e.g. the network black-holes an open connection) fails after
  // 30s and its client is dropped from the pool, instead of hanging and exhausting the pool.
  query_timeout: 30000,
});

// Test connection
pool.on('connect', () => {
  console.log('✓ Database connected');
});

pool.on('error', (err) => {
  console.error('Unexpected database error:', err);
});

export const query = async (text: string, params?: any[]) => {
  const start = Date.now();
  try {
    const res = await pool.query(text, params);
    const duration = Date.now() - start;
    console.log('Executed query', { text: text.substring(0, 100), duration, rows: res.rowCount });
    return res;
  } catch (error) {
    console.error('Database query error:', error);
    throw error;
  }
};

// Connectivity probe for health checks. Unlike query() it does not log every call, and
// query_timeout makes pg destroy the pooled client instead of leaking it when the server hangs.
// (A constant because @types/pg omits query_timeout from QueryConfig although pg honours it.)
const PING_QUERY = { text: 'SELECT 1', query_timeout: 5000 };
export const checkConnection = () => pool.query(PING_QUERY);

export const getClient = () => pool.connect();

export default pool;
