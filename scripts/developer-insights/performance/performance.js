const puppeteer = require('puppeteer');

async function analyzePerformance(url, options = {}) {
    const defaultOptions = {
        timeout: 30000,
        maxWaitTime: 10000,
    };
    options = { ...defaultOptions, ...options };

    const browser = await puppeteer.launch({
        headless: 'new',
        args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    
    const page = await browser.newPage();
    
    try {
        await page.setViewport({ width: 1280, height: 800 });
        const client = await page.target().createCDPSession();
        await client.send('Performance.enable');
        
        let totalJSSize = 0;
        let totalCSSSize = 0;
        let totalHTMLSize = 0;
        let totalResourceSize = 0;
        let jsRequests = 0;
        let cssRequests = 0;
        let htmlRequests = 0;
        let imageRequests = 0;
        let otherRequests = 0;
        let slowestResources = [];
        let uncaughtErrors = [];
        let consoleWarnings = [];

        // Track resource timings
        page.on('response', async response => {
            try {
                const type = response.request().resourceType();
                const size = response.headers()['content-length'] || 0;
                const timing = response.timing();
                
                if (timing?.receiveHeadersEnd && timing?.requestTime) {
                    const duration = timing.receiveHeadersEnd - timing.requestTime;
                    const url = response.url();
                    
                    if (duration > 500) { // Only track resources slower than 500ms
                        slowestResources.push({
                            url: url.split('/').slice(-2).join('/'), // Just show last part of URL
                            type,
                            duration: Math.round(duration),
                            size: Math.round(size / 1024) + 'KB'
                        });
                    }
                }

                switch(type) {
                    case 'script':
                        totalJSSize += parseInt(size);
                        jsRequests++;
                        break;
                    case 'stylesheet':
                        totalCSSSize += parseInt(size);
                        cssRequests++;
                        break;
                    case 'document':
                        totalHTMLSize += parseInt(size);
                        htmlRequests++;
                        break;
                    case 'image':
                        imageRequests++;
                        break;
                    default:
                        otherRequests++;
                }
                totalResourceSize += parseInt(size);
            } catch (e) {}
        });

        // Track errors and warnings
        page.on('pageerror', error => {
            uncaughtErrors.push(error.message.split('\n')[0]); // Just first line of error
        });

        page.on('console', msg => {
            if (msg.type() === 'warning') {
                consoleWarnings.push(msg.text().split('\n')[0]); // Just first line of warning
            }
        });

        await page.goto(url, {
            waitUntil: 'domcontentloaded',
            timeout: options.timeout
        });

        // Collect performance metrics
        const performanceMetrics = await page.evaluate(() => {
            return new Promise(resolve => {
                const data = {
                    timing: {},
                    memory: {},
                    resources: {},
                    webVitals: {}
                };

                // Navigation Timing
                const timing = performance.timing;
                data.timing = {
                    ttfb: timing.responseStart - timing.navigationStart,
                    domLoad: timing.domContentLoadedEventEnd - timing.navigationStart,
                    fullLoad: timing.loadEventEnd - timing.navigationStart,
                    dnsTime: timing.domainLookupEnd - timing.domainLookupStart,
                    connectionTime: timing.connectEnd - timing.connectStart,
                    sslTime: timing.secureConnectionStart ? timing.connectEnd - timing.secureConnectionStart : 0
                };

                // Memory Usage if available
                if (performance.memory) {
                    data.memory = {
                        jsHeapUsed: Math.round(performance.memory.usedJSHeapSize / (1024 * 1024)),
                        jsHeapTotal: Math.round(performance.memory.totalJSHeapSize / (1024 * 1024))
                    };
                }

                // Resource Timing
                const resources = performance.getEntriesByType('resource');
                data.resources = {
                    count: resources.length,
                    slowest: resources
                        .filter(r => r.duration > 500)
                        .map(r => ({
                            url: r.name.split('/').slice(-2).join('/'),
                            duration: Math.round(r.duration),
                            size: Math.round(r.transferSize / 1024) + 'KB'
                        }))
                        .slice(0, 5)
                };

                // Web Vitals
                const observer = new PerformanceObserver((list) => {
                    for (const entry of list.getEntries()) {
                        if (entry.name === 'first-contentful-paint') {
                            data.webVitals.fcp = Math.round(entry.startTime);
                        } else if (entry.name === 'largest-contentful-paint') {
                            data.webVitals.lcp = Math.round(entry.startTime);
                        }
                    }
                });

                observer.observe({ entryTypes: ['paint'] });

                // Layout Shifts
                let cls = 0;
                new PerformanceObserver((list) => {
                    for (const entry of list.getEntries()) {
                        if (!entry.hadRecentInput) {
                            cls += entry.value;
                        }
                    }
                    data.webVitals.cls = Number(cls.toFixed(3));
                }).observe({ entryTypes: ['layout-shift'] });

                // Give time for metrics to collect
                setTimeout(() => resolve(data), 2000);
            });
        });

        // Get additional metrics from CDP
        const cdpMetrics = await client.send('Performance.getMetrics');
        const getMetricValue = name => {
            const metric = cdpMetrics.metrics.find(m => m.name === name);
            return metric ? Math.round(metric.value) : null;
        };

        // Combine all metrics
        const results = {
            url,
            timestamp: new Date().toISOString(),
            performance: {
                timing: {
                    timeToFirstByte: performanceMetrics.timing.ttfb + 'ms',
                    domLoaded: performanceMetrics.timing.domLoad + 'ms',
                    fullyLoaded: performanceMetrics.timing.fullLoad + 'ms',
                    dnsLookup: performanceMetrics.timing.dnsTime + 'ms',
                    tcpConnection: performanceMetrics.timing.connectionTime + 'ms',
                    sslHandshake: performanceMetrics.timing.sslTime + 'ms'
                },
                webVitals: {
                    firstContentfulPaint: performanceMetrics.webVitals.fcp + 'ms',
                    largestContentfulPaint: performanceMetrics.webVitals.lcp + 'ms',
                    cumulativeLayoutShift: performanceMetrics.webVitals.cls
                },
                resources: {
                    total: {
                        requests: jsRequests + cssRequests + htmlRequests + imageRequests + otherRequests,
                        size: Math.round(totalResourceSize / 1024) + 'KB'
                    },
                    byType: {
                        js: { requests: jsRequests, size: Math.round(totalJSSize / 1024) + 'KB' },
                        css: { requests: cssRequests, size: Math.round(totalCSSSize / 1024) + 'KB' },
                        html: { requests: htmlRequests, size: Math.round(totalHTMLSize / 1024) + 'KB' },
                        images: { requests: imageRequests },
                        other: { requests: otherRequests }
                    }
                },
                memory: {
                    jsHeapUsed: performanceMetrics.memory.jsHeapUsed + 'MB',
                    jsHeapTotal: performanceMetrics.memory.jsHeapTotal + 'MB',
                    nodes: getMetricValue('Nodes'),
                    jsEventListeners: getMetricValue('JSEventListeners')
                }
            },
            issues: {
                slowResources: slowestResources
                    .sort((a, b) => b.duration - a.duration)
                    .slice(0, 5),
                jsErrors: uncaughtErrors.slice(0, 5),
                warnings: consoleWarnings.slice(0, 5)
            }
        };

        return results;

    } finally {
        await browser.close();
    }
}

async function main() {
    const url = process.argv[2];

    if (!url) {
        console.error('Usage: node performance.js <url>');
        process.exit(1);
    }

    try {
        const results = await analyzePerformance(url);
        console.log(JSON.stringify(results, null, 2));
    } catch (error) {
        console.error('Analysis failed:', error.message);
        process.exit(1);
    }
}

if (require.main === module) {
    main();
}

module.exports = analyzePerformance;