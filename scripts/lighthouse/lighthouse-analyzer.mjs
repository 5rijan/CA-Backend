import lighthouse from 'lighthouse';
import { launch } from 'chrome-launcher';

async function runLighthouseAnalysis(url, timeout = 60000) {
    let chrome;
    let timeoutHandle;

    try {
        chrome = await launch({
            chromeFlags: ['--headless', '--disable-gpu', '--no-sandbox']
        });

        const options = {
            logLevel: 'silent',
            output: 'json',
            port: chrome.port,
            maxWaitForLoad: 30000, // 30 second max wait
            throttlingMethod: 'simulate', // Use simulated throttling for faster analysis
            onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo', 'pwa'], // Only analyze essential categories
            skipAudits: ['full-page-screenshot', 'screenshot-thumbnails'], // Skip heavy audits
            settings: {
                formFactor: 'mobile',
                screenEmulation: {
                    mobile: true,
                    width: 360,
                    height: 640,
                    deviceScaleFactor: 2,
                },
                throttling: {
                    rttMs: 150,
                    throughputKbps: 1638400,
                    cpuSlowdownMultiplier: 2,
                    requestLatencyMs: 150,
                    downloadThroughputKbps: 1474560,
                    uploadThroughputKbps: 675840
                },
                maxWaitForFcp: 15000,
                maxWaitForLoad: 30000,
            }
        };

        // Set a timeout for the entire Lighthouse analysis
        const timeoutPromise = new Promise((_, reject) => {
            timeoutHandle = setTimeout(() => {
                reject(new Error(`Lighthouse analysis timed out after ${timeout}ms`));
            }, timeout);
        });

        const results = await Promise.race([
            lighthouse(url, options),
            timeoutPromise
        ]);

        clearTimeout(timeoutHandle);

        const lhr = results.lhr;

        // Build response object
        const response = {
            siteInfo: {
                url: lhr.finalUrl,
                fetchTime: lhr.fetchTime,
                device: lhr.configSettings.formFactor,
                network: {
                    rtt: lhr.configSettings.throttling.rttMs,
                    throughput: lhr.configSettings.throttling.throughputKbps
                },
                cpu: {
                    benchmarkIndex: lhr.environment.benchmarkIndex,
                    slowdownMultiplier: lhr.configSettings.throttling.cpuSlowdownMultiplier
                }
            },
            coreMetrics: {},
            performanceMetrics: {},
            opportunities: [],
            diagnostics: [],
            bestPractices: [],
            accessibility: {},
            seo: [],
            pwa: [],
            additionalInsights: {}
        };

        // Core Metrics
        Object.entries(lhr.categories).forEach(([key, category]) => {
            response.coreMetrics[key] = {
                title: category.title,
                score: Math.round(category.score * 100),
                description: category.description
            };
        });

        // Performance Metrics
        const performanceMetrics = [
            'first-contentful-paint', 'speed-index', 'largest-contentful-paint',
            'interactive', 'total-blocking-time', 'cumulative-layout-shift',
            'server-response-time', 'max-potential-fid', 'mainthread-work-breakdown',
            'bootup-time', 'network-rtt', 'network-server-latency', 'dom-size',
            'critical-request-chains'
        ];

        performanceMetrics.forEach(metric => {
            const result = lhr.audits[metric];
            if (!result) return;
            
            response.performanceMetrics[metric] = {
                title: result.title,
                displayValue: result.displayValue,
                score: result.score !== null ? Math.round(result.score * 100) : null,
                description: result.description,
                details: result.details?.items?.slice(0, 3) || []
            };
        });

        // Opportunities
        const opportunities = Object.values(lhr.audits).filter(audit => 
            audit.details && audit.details.type === 'opportunity' && audit.score !== null && audit.score < 1
        );

        response.opportunities = opportunities.map(opp => ({
            title: opp.title,
            score: Math.round(opp.score * 100),
            description: opp.description,
            estimatedSavings: opp.displayValue,
            details: opp.details?.items?.map(item => ({
                url: item.url || 'N/A',
                savings: {
                    time: item.wastedMs,
                    bytes: item.wastedBytes,
                    percent: item.wastedPercent
                }
            })) || []
        }));

        // Diagnostics
        response.diagnostics = Object.values(lhr.audits)
            .filter(audit => audit.details && audit.details.type === 'diagnostic')
            .map(diag => ({
                title: diag.title,
                description: diag.description,
                details: diag.details?.items?.slice(0, 5) || []
            }));

        // Best Practices
        response.bestPractices = Object.values(lhr.audits)
            .filter(audit => 
                (audit.details && audit.details.type === 'table' && audit.scoreDisplayMode === 'binary') ||
                audit.group === 'best-practices'
            )
            .filter(audit => audit.scoreDisplayMode !== 'notApplicable')
            .map(practice => ({
                title: practice.title,
                passed: practice.score === 1,
                description: practice.description,
                details: practice.details?.items || []
            }));

        // Accessibility
        const a11yMetrics = Object.values(lhr.audits)
            .filter(audit => audit.group === 'a11y' && audit.scoreDisplayMode !== 'notApplicable');

        response.accessibility = a11yMetrics.reduce((acc, metric) => {
            const category = metric.group || 'Other';
            if (!acc[category]) {
                acc[category] = [];
            }
            acc[category].push({
                title: metric.title,
                passed: metric.score === 1,
                description: metric.description,
                details: metric.details?.items || []
            });
            return acc;
        }, {});

        // SEO
        response.seo = Object.values(lhr.audits)
            .filter(audit => audit.group === 'seo' && audit.scoreDisplayMode !== 'notApplicable')
            .map(metric => ({
                title: metric.title,
                passed: metric.score === 1,
                description: metric.description,
                details: metric.details?.items || []
            }));

        // PWA
        response.pwa = Object.values(lhr.audits)
            .filter(audit => audit.group === 'pwa' && audit.scoreDisplayMode !== 'notApplicable')
            .map(metric => ({
                title: metric.title,
                passed: metric.score === 1,
                description: metric.description,
                details: metric.details?.items || []
            }));

        // Additional Insights
        if (lhr.audits['network-requests']) {
            const networkData = lhr.audits['network-requests'].details.items;
            const totalBytes = networkData.reduce((acc, item) => acc + (item.transferSize || 0), 0);
            const byResourceType = networkData.reduce((acc, item) => {
                acc[item.resourceType] = (acc[item.resourceType] || 0) + 1;
                return acc;
            }, {});

            response.additionalInsights.network = {
                totalRequests: networkData.length,
                totalTransferSize: Math.round(totalBytes / 1024),
                requestsByResourceType: byResourceType
            };
        }

        return {
            success: true,
            data: response
        };

    } catch (error) {
        return {
            success: false,
            error: error.message
        };
    } finally {
        if (timeoutHandle) {
            clearTimeout(timeoutHandle);
        }
        if (chrome) {
            await chrome.kill();
        }
    }
}

// CLI handling
if (process.argv[1] === new URL(import.meta.url).pathname) {
    const url = process.argv[2];
    if (!url) {
        console.error('Please provide a URL to analyze');
        console.log('Usage: node lighthouse-analyzer.mjs https://example.com');
        process.exit(1);
    }

    console.time('Analysis Duration');
    runLighthouseAnalysis(url).then((result) => {
        console.log(JSON.stringify(result, null, 2));
        console.timeEnd('Analysis Duration');
    });
}

export default runLighthouseAnalysis;