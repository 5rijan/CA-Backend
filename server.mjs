import express from 'express';
import cors from 'cors';
import { exec } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import helmet from 'helmet';
import winston from 'winston';

const execAsync = promisify(exec);
const app = express();

// Configuration constants
const HEAP_SIZE_MB = 6144; // 6GB for Node.js heap (out of 8GB total)
const WARNING_THRESHOLD = 85; // 85% of heap size
const CRITICAL_THRESHOLD = 95; // 95% of heap size
const MAX_QUEUE_TIME = 60000; // 1 minute
const COOLDOWN_PERIOD = 10000; // 10 second cooldown
const MAX_CONCURRENT_EXECUTIONS = 4; // Based on 4 vCPUs

// Configure Winston logger
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    winston.format.json()
  ),
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.printf(({ timestamp, level, message, ...meta }) => {
          const simplifiedMeta = {
            ...(meta.requestId && { id: meta.requestId }),
            ...(meta.url && { url: meta.url }),
            ...(meta.script && { script: meta.script }),
            ...(meta.queueSize && { queue: meta.queueSize }),
            ...(meta.memory && { mem: `${meta.memory.percentage}%` }),
            ...(meta.executionTime && { time: `${meta.executionTime}ms` })
          };
          
          let logLine = `[${timestamp}] ${level}: ${message}`;
          if (Object.keys(simplifiedMeta).length) {
            logLine += ` | ${JSON.stringify(simplifiedMeta, null, 0)}`;
          }
          return logLine.replace(/\n/g, ' '); // Remove newlines for compact format
        })
      )
    }),
    new winston.transports.File({ 
      filename: 'logs/error.log', 
      level: 'error',
      maxsize: 5242880, // 5MB
      maxFiles: 5,
    }),
    new winston.transports.File({ 
      filename: 'logs/server.log',
      maxsize: 5242880, // 5MB
      maxFiles: 5,
    })
  ]
});

// Queue implementation
class RequestQueue {
  constructor() {
    this.queue = new Map();
    this.processing = new Set();
    this.isProcessing = false;
    this.lastCooldown = 0;
    this.lastStatusLog = 0;
    this.stats = {
      totalProcessed: 0,
      totalExpired: 0,
      totalErrors: 0
    };

    // Set Node.js heap size
    process.env.NODE_OPTIONS = `--max-old-space-size=${HEAP_SIZE_MB}`;
  }

  getMemoryStats() {
    const memUsage = process.memoryUsage();
    
    return {
      heapUsed: Math.round(memUsage.heapUsed / 1024 / 1024),
      heapTotal: Math.round(memUsage.heapTotal / 1024 / 1024),
      rss: Math.round(memUsage.rss / 1024 / 1024),
      external: Math.round(memUsage.external / 1024 / 1024),
      percentage: Math.round((memUsage.heapUsed / (HEAP_SIZE_MB * 1024 * 1024)) * 100)
    };
  }

  add(id, task, metadata) {
    this.queue.set(id, {
      task,
      timestamp: Date.now(),
      metadata
    });
    
    logger.debug('Request queued', {
      requestId: id,
      queueSize: this.queue.size,
      processing: this.processing.size,
      ...metadata
    });
    
    this.process();
  }

  async process() {
    if (this.isProcessing || this.queue.size === 0) return;
    this.isProcessing = true;

    try {
      const memStats = this.getMemoryStats();
      const now = Date.now();

      // Log status every 5 seconds
      if (now - this.lastStatusLog > 5000) {
        logger.info('Server status', {
          memory: {
            used: `${memStats.heapUsed}MB`,
            total: `${memStats.heapTotal}MB`,
            rss: `${memStats.rss}MB`,
            percentage: `${memStats.percentage}%`
          },
          queueSize: this.queue.size,
          activeRequests: this.processing.size,
          stats: this.stats
        });
        this.lastStatusLog = now;
      }

      // Memory management
      if (memStats.percentage >= CRITICAL_THRESHOLD) {
        if (now - this.lastCooldown > COOLDOWN_PERIOD) {
          logger.warn('Critical memory usage - initiating cooldown', {
            memory: memStats,
            droppedRequests: this.queue.size + this.processing.size
          });

          this.queue.clear();
          this.lastCooldown = now;
          await new Promise(resolve => setTimeout(resolve, COOLDOWN_PERIOD));
          if (global.gc) global.gc();
          return;
        }
      } else if (memStats.percentage >= WARNING_THRESHOLD) {
        logger.warn('High memory usage warning', {
          memory: memStats,
          queueSize: this.queue.size,
          activeRequests: this.processing.size
        });
      }

      // Process queue
      for (const [id, { task, timestamp, metadata }] of this.queue) {
        // Check for expired requests
        if (now - timestamp > MAX_QUEUE_TIME) {
          this.queue.delete(id);
          this.stats.totalExpired++;
          
          logger.warn('Request expired', {
            requestId: id,
            queueTime: now - timestamp,
            ...metadata
          });
          
          continue;
        }

        // Process if capacity available
        if (this.processing.size < MAX_CONCURRENT_EXECUTIONS) {
          this.queue.delete(id);
          this.processing.add(id);
          
          logger.info('Processing request', {
            requestId: id,
            queueTime: now - timestamp,
            ...metadata
          });
          
          task()
            .then(() => {
              this.stats.totalProcessed++;
              logger.debug('Request completed successfully', {
                requestId: id,
                processingTime: Date.now() - timestamp,
                ...metadata
              });
            })
            .catch((error) => {
              this.stats.totalErrors++;
              logger.error('Request failed', {
                requestId: id,
                error: error.message,
                processingTime: Date.now() - timestamp,
                ...metadata
              });
            })
            .finally(() => {
              this.processing.delete(id);
              this.process();
            });
        }
      }
    } finally {
      this.isProcessing = false;
      
      if (this.queue.size > 0) {
        setTimeout(() => this.process(), 100);
      }
    }
  }
}

const queue = new RequestQueue();

// Security configuration
const ALLOWED_ORIGINS = [
    'https://www.cozynalytics.com',
    'https://cozynalytics.com',
    'http://localhost:3000'
  ];
  
const corsOptions = {
  origin: (origin, callback) => {
    if (!origin || ALLOWED_ORIGINS.includes(origin)) {
      callback(null, true);
    } else {
      logger.warn('CORS rejection', { origin });
      callback(new Error('Not allowed by CORS'));
    }
  },
  methods: ['POST'],
  allowedHeaders: ['Content-Type', 'Authorization']
};

// URL validation
const validateUrl = (url) => {
  if (!url) throw new Error('URL is required');
  
  let cleanUrl = url.trim();
  if (!cleanUrl.startsWith('http://') && !cleanUrl.startsWith('https://')) {
    cleanUrl = 'https://' + cleanUrl;
  }

  const urlObj = new URL(cleanUrl);
  if (process.env.NODE_ENV !== 'development' && 
      (urlObj.hostname === 'localhost' || urlObj.hostname === '127.0.0.1')) {
    throw new Error('Invalid URL');
  }

  return cleanUrl;
};

// Script execution
const executeScript = async (scriptPath, url, additionalParams = '') => {
  const fullPath = path.join(process.cwd(), scriptPath);
  
  if (!fullPath.startsWith(process.cwd())) {
    throw new Error('Invalid script path');
  }

  const startTime = Date.now();
  const { stdout } = await execAsync(
    `node --max-old-space-size=${Math.floor(HEAP_SIZE_MB/4)} ${fullPath} ${url} ${additionalParams}`.trim(),
    {
      timeout: 45000,
      maxBuffer: 1024 * 1024 * 10
    }
  );

  logger.info('Script execution completed', {
    script: path.basename(scriptPath),
    executionTime: Date.now() - startTime,
    url
  });

  // Return raw output for specific endpoints
  if (scriptPath.includes('lighthouse') || 
      scriptPath.includes('screenshot') || 
      scriptPath.includes('monitor') ||
      scriptPath.includes('premium')) {
    return stdout; // Return raw output directly
  }

  // For other endpoints, try parsing JSON
  try {
    return JSON.parse(stdout);
  } catch (e) {
    throw e;
  }
};

// Error handler
const handleError = (error, requestId) => {
  const statusCode = error.message.includes('URL') ? 400 :
                    error.message.includes('timeout') ? 504 :
                    error.message.includes('CORS') ? 403 : 500;

  logger.error('Request error', {
    requestId,
    error: error.message,
    statusCode,
    stack: error.stack
  });

  return {
    statusCode,
    error: {
      message: statusCode === 400 ? 'Invalid URL provided' :
               statusCode === 504 ? 'Request timed out' :
               statusCode === 403 ? 'Access denied' : 'Internal server error',
      details: error.message,
      type: error.name || 'Error'
    }
  };
};

// Endpoint creator
const createEndpoint = (type, scriptPath) => {
  return async (req, res) => {
    const requestId = req.id;
    const metadata = {
      type,
      script: path.basename(scriptPath),
      origin: req.get('origin')
    };

    queue.add(requestId, async () => {
      try {
        const url = validateUrl(req.body.url);
        const result = await executeScript(scriptPath, url);
        
        if (!res.headersSent) {
          res.json({
            success: true,
            data: {
              [type.toLowerCase()]: result
            }
          });
        }
      } catch (error) {
        if (!res.headersSent) {
          const { statusCode, error: errorResponse } = handleError(error, requestId);
          res.status(statusCode).json({ success: false, error: errorResponse });
        }
      }
    }, metadata);
  };
};

// Middleware setup
app.use(helmet());
app.use(cors(corsOptions));
app.use(express.json({ limit: '1mb' }));

// Request tracking middleware
app.use((req, res, next) => {
  const requestId = Date.now().toString(36) + Math.random().toString(36).substr(2);
  req.id = requestId;
  
  logger.verbose('Request received', {
    requestId,
    method: req.method,
    url: req.url,
    origin: req.get('origin')
  });
  
  next();
});

// API endpoints
app.post('/api/lighthouse', createEndpoint('Lighthouse', 'scripts/lighthouse/lighthouse-analyzer.mjs'));
app.post('/api/seo', createEndpoint('SEO', 'scripts/content-insights/seo/seo.js'));
app.post('/api/creative', createEndpoint('Creative', 'scripts/creative-insights/creative.js'));
app.post('/api/validate-url', createEndpoint('Validation', 'scripts/url-validator.js'));
app.post('/api/monitor', createEndpoint('Monitoring', 'scripts/developer-insights/api-monitor/api-monitor.js'));
app.post('/api/performance', createEndpoint('Performance', 'scripts/developer-insights/performance/performance.js'));
app.post('/api/web-tech', createEndpoint('WebTech', 'scripts/web-tech/analyzer.js'));
// Health check endpoint
app.get('/monitoring/health', (req, res) => {
  const memStats = queue.getMemoryStats();
  
  res.json({
    uptime: process.uptime(),
    memory: {
      heapUsed: `${memStats.heapUsed}MB`,
      heapTotal: `${memStats.heapTotal}MB`,
      rss: `${memStats.rss}MB`,
      external: `${memStats.external}MB`,
      percentage: `${memStats.percentage}%`
    },
    queue: {
      waiting: queue.queue.size,
      processing: queue.processing.size,
      stats: queue.stats
    },
    timestamp: new Date().toISOString()
  });
});

// Start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
  logger.info(`Server started`, {
    port: PORT,
    environment: process.env.NODE_ENV || 'development',
    nodeVersion: process.version,
    memory: queue.getMemoryStats()
  });
});

// Graceful shutdown
process.on('SIGTERM', () => {
  logger.info('SIGTERM received. Shutting down...');
  process.exit(0);
});

export default app;