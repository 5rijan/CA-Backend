const puppeteer = require('puppeteer');

class WebAnalyzer {
  constructor(options = {}) {
    this.options = {
      timeout: 60000, // Increased timeout
      maxWaitTime: 10000,
      viewport: { width: 1280, height: 800 },
      ...options
    };

    this.networkData = {
      requests: new Map(),
      resourceTypes: new Map(),
      domains: new Map(),
      fileTypes: new Map(),
      headers: new Set(),
      apiRequests: [],
      errorRequests: [],
      websocketConnections: []
    };

    this.performanceData = {
      resourceSizes: {
        js: 0,
        css: 0,
        html: 0,
        total: 0
      },
      requestCounts: {
        js: 0,
        css: 0,
        html: 0,
        image: 0,
        other: 0
      },
      slowResources: [],
      errors: [],
      warnings: []
    };
  }

  async initialize() {
    this.browser = await puppeteer.launch({
      headless: 'new',
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--enable-precise-memory-info',
        '--js-flags="--expose-gc"'
      ]
    });

    this.page = await this.browser.newPage();
    this.client = await this.page.target().createCDPSession();

    await Promise.all([
      this.page.setViewport(this.options.viewport),
      this.page.setCacheEnabled(false),
      this.page.setRequestInterception(true),
      this.client.send('Performance.enable'),
      this.client.send('Network.enable', {
        maxPostDataSize: 65536
      })
    ]);

    // Enable Security domain only if supported
    try {
      await this.client.send('Security.enable');
    } catch (error) {
      console.warn('Security domain is not supported:', error);
    }

    this.setupEventListeners();
  }

    setupEventListeners() {
        // Network monitoring
        this.page.on('request', (request) => this.handleRequest(request));
        this.page.on('response', (response) => this.handleResponse(response));
        this.page.on('requestfailed', (request) => this.handleRequestFailure(request));

        // Error tracking
        this.page.on('pageerror', error => {
            this.performanceData.errors.push({
                type: 'uncaught',
                message: error.message.split('\n')[0],
                timestamp: Date.now()
            });
        });

        // Console monitoring
        this.page.on('console', msg => {
            if (msg.type() === 'warning' || msg.type() === 'error') {
                this.performanceData.warnings.push({
                    type: msg.type(),
                    text: msg.text().split('\n')[0],
                    timestamp: Date.now()
                });
            }
        });

        // WebSocket monitoring
        this.client.on('Network.webSocketCreated', ({ requestId, url }) => {
            this.networkData.websocketConnections.push({
                id: requestId,
                url,
                status: 'created',
                timestamp: Date.now()
            });
        });
    }

    async handleRequest(request) {
        const reqUrl = request.url();
        try {
            const reqDomain = new URL(reqUrl).hostname;
            const resourceType = request.resourceType();

            this.networkData.requests.set(reqUrl, {
                url: reqUrl,
                method: request.method(),
                resourceType,
                headers: request.headers(),
                timestamp: Date.now(),
                domain: reqDomain,
                isThirdParty: !reqDomain.includes(this.baseDomain)
            });

            // Track API requests
            if (this.isApiRequest(request)) {
                this.networkData.apiRequests.push({
                    url: reqUrl,
                    method: request.method(),
                    headers: request.headers(),
                    timestamp: Date.now()
                });
            }

            this.updateMetrics(resourceType, reqDomain, reqUrl);
        } catch (error) {
            console.error('Request handling error:', error);
        }

        request.continue();
    }

    async handleResponse(response) {
        try {
            const request = response.request();
            const timing = response.timing();
            const size = parseInt(response.headers()['content-length']) || 0;

            this.updateResourceMetrics(request.resourceType(), size);

            if (timing && timing.receiveHeadersEnd > 0) {
                const duration = timing.receiveHeadersEnd - timing.requestTime;
                if (duration > 500) {
                    this.performanceData.slowResources.push({
                        url: response.url().split('/').slice(-2).join('/'),
                        type: request.resourceType(),
                        duration: Math.round(duration),
                        size: Math.round(size / 1024) + 'KB',
                        timestamp: Date.now()
                    });
                }
            }

            // Capture API responses
            if (this.isApiRequest(request)) {
                await this.captureApiResponse(response);
            }
        } catch (error) {
            console.error('Response handling error:', error);
        }
    }

    async analyze(url) {
        try {
          await this.initialize();
          this.baseDomain = new URL(url).hostname;
    
          // Navigate to the page with retries and fallback
          try {
            await this.page.goto(url, {
              waitUntil: 'networkidle0',
              timeout: this.options.timeout
            });
          } catch (error) {
            if (error.name === 'TimeoutError') {
              console.warn('Navigation timeout exceeded. Falling back to DOMContentLoaded.');
              await this.page.goto(url, {
                waitUntil: 'domcontentloaded',
                timeout: this.options.timeout
              });
            } else {
              throw error;
            }
          }
    
          // Collect metrics after the page has loaded
          const [pageMetrics, performanceMetrics] = await Promise.all([
            this.collectPageMetrics(),
            this.collectPerformanceMetrics()
          ]);
    
          const results = {
            url,
            timestamp: new Date().toISOString(),
            performance: {
              timing: pageMetrics.timing,
              webVitals: pageMetrics.webVitals,
              resources: {
                total: {
                  requests: this.getTotalRequests(),
                  size: this.formatSize(this.performanceData.resourceSizes.total)
                },
                byType: this.getResourceBreakdown()
              },
              memory: await this.getMemoryMetrics(),
              security: await this.getSecurityMetrics(),
              network: {
                domains: Object.fromEntries(this.networkData.domains),
                apiEndpoints: this.networkData.apiRequests,
                websockets: this.networkData.websocketConnections,
                errorRequests: this.networkData.errorRequests
              }
            },
            issues: {
              slowResources: this.performanceData.slowResources,
              errors: this.performanceData.errors,
              warnings: this.performanceData.warnings
            },
            metrics: performanceMetrics
          };
    
          return results;
    
        } catch (error) {
          // Return a structured error response
          return {
            url,
            timestamp: new Date().toISOString(),
            error: {
              name: error.name,
              message: error.message,
              stack: error.stack
            },
            performance: null,
            issues: null,
            metrics: null
          };
        } finally {
          await this.cleanup();
        }
      }
    
    // Helper methods
    isApiRequest(request) {
        const url = request.url();
        return request.resourceType() === 'xhr' ||
            url.includes('/api/') ||
            url.endsWith('.json') ||
            request.headers()['accept']?.includes('application/json');
    }

    async captureApiResponse(response) {
        try {
            const contentType = response.headers()['content-type'];
            if (contentType?.includes('application/json')) {
                const jsonResponse = await response.json();
                this.networkData.apiRequests.push({
                    url: response.url(),
                    status: response.status(),
                    responseData: jsonResponse,
                    timestamp: Date.now()
                });
            }
        } catch (error) {
            // Skip invalid JSON responses
        }
    }

    async collectPageMetrics() {
        const timing = await this.page.evaluate(() => JSON.stringify(window.performance.timing));
        const webVitals = await this.page.evaluate(() => {
            return {
                loadTime: window.performance.timing.loadEventEnd - window.performance.timing.navigationStart,
                domContentLoadedTime: window.performance.timing.domContentLoadedEventEnd - window.performance.timing.navigationStart,
                firstContentfulPaint: window.performance.getEntriesByName('first-contentful-paint')[0]?.startTime || 0,
                largestContentfulPaint: window.performance.getEntriesByName('largest-contentful-paint')[0]?.startTime || 0,
                cumulativeLayoutShift: window.performance.getEntriesByName('cumulative-layout-shift')[0]?.value || 0
            };
        });

        return {
            timing: JSON.parse(timing),
            webVitals
        };
    }

    async collectPerformanceMetrics() {
        const performanceMetrics = await this.client.send('Performance.getMetrics');
        return performanceMetrics.metrics.reduce((acc, metric) => {
            acc[metric.name] = metric.value;
            return acc;
        }, {});
    }

    updateMetrics(resourceType, domain, url) {
        if (!this.networkData.resourceTypes.has(resourceType)) {
            this.networkData.resourceTypes.set(resourceType, 0);
        }
        this.networkData.resourceTypes.set(resourceType, this.networkData.resourceTypes.get(resourceType) + 1);

        if (!this.networkData.domains.has(domain)) {
            this.networkData.domains.set(domain, 0);
        }
        this.networkData.domains.set(domain, this.networkData.domains.get(domain) + 1);

        const fileType = url.split('.').pop();
        if (!this.networkData.fileTypes.has(fileType)) {
            this.networkData.fileTypes.set(fileType, 0);
        }
        this.networkData.fileTypes.set(fileType, this.networkData.fileTypes.get(fileType) + 1);
    }

    updateResourceMetrics(resourceType, size) {
        switch (resourceType) {
            case 'script':
                this.performanceData.resourceSizes.js += size;
                this.performanceData.requestCounts.js++;
                break;
            case 'stylesheet':
                this.performanceData.resourceSizes.css += size;
                this.performanceData.requestCounts.css++;
                break;
            case 'document':
                this.performanceData.resourceSizes.html += size;
                this.performanceData.requestCounts.html++;
                break;
            case 'image':
                this.performanceData.requestCounts.image++;
                break;
            default:
                this.performanceData.requestCounts.other++;
                break;
        }

        // Update total size
        this.performanceData.resourceSizes.total += size;
    }

    async handleRequestFailure(request) {
        const reqUrl = request.url();
        this.networkData.errorRequests.push({
            url: reqUrl,
            method: request.method(),
            resourceType: request.resourceType(),
            timestamp: Date.now(),
            error: request.failure()?.errorText || 'Unknown error'
        });
    }

    getTotalRequests() {
        return this.networkData.requests.size;
    }

    getResourceBreakdown() {
        return {
            js: this.performanceData.requestCounts.js,
            css: this.performanceData.requestCounts.css,
            html: this.performanceData.requestCounts.html,
            image: this.performanceData.requestCounts.image,
            other: this.performanceData.requestCounts.other
        };
    }

    formatSize(bytes) {
        const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
        if (bytes === 0) return '0 Byte';
        const i = parseInt(Math.floor(Math.log(bytes) / Math.log(1024)));
        return Math.round(bytes / Math.pow(1024, i), 2) + ' ' + sizes[i];
    }

    async getMemoryMetrics() {
        const metrics = await this.client.send('Performance.getMetrics');
        const memoryUsage = metrics.metrics.find(m => m.name === 'JSHeapUsedSize');
        return {
            jsHeapUsedSize: memoryUsage?.value || 0
        };
    }

    async getSecurityMetrics() {
        try {
            // Check if the Security domain is supported
            const domains = await this.client.send('DOMAIN.enable');
            if (!domains.Security) {
                console.warn('Security domain is not supported.');
                return {
                    isSecure: false,
                    issues: []
                };
            }

            // Get security state
            const securityState = await this.client.send('Security.getSecurityState');
            return {
                isSecure: securityState.schemeIsCryptographic,
                issues: securityState.securityIssues || []
            };
        } catch (error) {
            console.error('Error fetching security metrics:', error);
            return {
                isSecure: false,
                issues: []
            };
        }
    }

    async cleanup() {
        if (this.client) {
            await this.client.detach();
        }
        if (this.browser) {
            await this.browser.close();
        }
    }
}

// CLI handling
if (require.main === module) {
    const url = process.argv[2];
    if (!url) {
        console.error('Usage: node analyzer.js <url>');
        process.exit(1);
    }

    console.time('Analysis Duration');
    const analyzer = new WebAnalyzer();
    analyzer.analyze(url)
        .then(results => {
            console.log(JSON.stringify(results, null, 2));
            console.timeEnd('Analysis Duration');
        })
        .catch(error => {
            console.error('Analysis failed:', error);
            process.exit(1);
        });
}

module.exports = WebAnalyzer;