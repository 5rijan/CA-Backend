const puppeteer = require('puppeteer');
const { parse } = require('node-html-parser');
const axios = require('axios');

// Utility function to handle timeouts
const timeout = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Retry mechanism for failed operations
async function retry(fn, retries = 3, delay = 1000) {
    try {
        return await fn();
    } catch (error) {
        if (retries === 0) throw error;
        await timeout(delay);
        return retry(fn, retries - 1, delay * 2);
    }
}

// Validate URL format
function isValidUrl(string) {
    try {
        new URL(string);
        return true;
    } catch (_) {
        return false;
    }
}

async function analyzeSEO(url) {
    // Input validation
    if (!url || !isValidUrl(url)) {
        throw new Error('Invalid URL provided');
    }

    let browser = null;
    let page = null;

    try {
        browser = await retry(async () => 
            await puppeteer.launch({
                headless: 'new',
                args: [
                    '--no-sandbox',
                    '--disable-setuid-sandbox',
                    '--disable-dev-shm-usage',
                    '--disable-accelerated-2d-canvas',
                    '--disable-gpu',
                    '--window-size=1920x1080'
                ],
                defaultViewport: {
                    width: 1920,
                    height: 1080
                }
            })
        );

        page = await browser.newPage();
        
        // Set default timeout
        page.setDefaultTimeout(30000);
        
        // Enable request interception for optimization
        await page.setRequestInterception(true);
        
        // Block unnecessary resources
        page.on('request', (req) => {
            if (['image', 'stylesheet', 'font', 'media'].includes(req.resourceType())) {
                req.abort();
            } else {
                req.continue();
            }
        });

        // Handle console errors
        page.on('console', msg => {
            if (msg.type() === 'error') {
                console.error('Page Error:', msg.text());
            }
        });

        // Handle page errors
        page.on('pageerror', error => {
            console.error('Page Error:', error.message);
        });

        let results = {
            url,
            timestamp: new Date().toISOString(),
            basicSEO: {},
            contentAnalysis: {},
            keywordAnalysis: {},
            technical: {},
            social: {},
            accessibility: {},
            competition: {},
            errors: []
        };

        // Navigate to page with retry mechanism
        await retry(async () => {
            await page.goto(url, {
                waitUntil: 'domcontentloaded',
                timeout: 15000
            });
            await timeout(2000);
        });

        // Wrap each evaluation in try-catch and retry mechanism
        try {
            results.basicSEO = await retry(async () => {
                return await page.evaluate(() => {
                    const getMetaContent = (name) => {
                        const meta = document.querySelector(`meta[name="${name}"]`) || 
                                   document.querySelector(`meta[property="${name}"]`);
                        return meta ? meta.getAttribute('content') : null;
                    };

                    const title = document.title;
                    const titleLength = title.length;
                    const metaDescription = getMetaContent('description');
                    const canonical = document.querySelector('link[rel="canonical"]')?.href;
                    const robots = getMetaContent('robots');
                    const language = document.documentElement.lang;
                    const favicon = document.querySelector('link[rel="icon"]')?.href ||
                                  document.querySelector('link[rel="shortcut icon"]')?.href;
                    
                    const hreflangs = Array.from(document.querySelectorAll('link[rel="alternate"][hreflang]'))
                        .map(link => ({
                            lang: link.getAttribute('hreflang'),
                            href: link.getAttribute('href')
                        }));

                    return {
                        title,
                        titleLength,
                        metaDescription,
                        metaDescriptionLength: metaDescription?.length || 0,
                        canonical,
                        robots,
                        language,
                        favicon,
                        hreflangs,
                        hasXmlSitemap: !!document.querySelector('link[rel="sitemap"]'),
                        urlStructure: {
                            length: window.location.pathname.length,
                            segments: window.location.pathname.split('/').filter(Boolean).length,
                            isClean: !window.location.pathname.includes('?')
                        }
                    };
                });
            });
        } catch (error) {
            results.errors.push({
                section: 'basicSEO',
                error: error.message
            });
        }

        try {
            results.contentAnalysis = await retry(async () => {
                return await page.evaluate(() => {
                    const text = document.body.innerText;
                    const words = text.trim().split(/\s+/);
                    
                    const headingStructure = {};
                    ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].forEach(tag => {
                        const headings = Array.from(document.querySelectorAll(tag));
                        headingStructure[tag] = {
                            count: headings.length,
                            text: headings.map(h => h.textContent.trim()),
                            length: headings.map(h => h.textContent.trim().length),
                            hasKeywords: headings.map(h => h.textContent.toLowerCase().includes('keyword'))
                        };
                    });

                    const images = Array.from(document.querySelectorAll('img')).map(img => ({
                        src: img.src,
                        alt: img.alt,
                        hasAlt: !!img.alt,
                        width: img.width,
                        height: img.height,
                        fileSize: img.src.length,
                        isLazy: img.loading === 'lazy',
                        isResponsive: img.srcset !== null || img.sizes !== null
                    }));

                    const links = Array.from(document.querySelectorAll('a')).map(a => ({
                        href: a.href,
                        text: a.textContent.trim(),
                        isInternal: a.href.includes(window.location.hostname),
                        hasTitle: !!a.title,
                        rel: a.rel,
                        target: a.target,
                        isNofollow: a.rel?.includes('nofollow'),
                        anchorTextLength: a.textContent.trim().length,
                        isInNavigation: a.closest('nav') !== null
                    }));

                    const sentences = text.split(/[.!?]+/);
                    const avgWordsPerSentence = words.length / sentences.length;
                    const paragraphs = Array.from(document.querySelectorAll('p'));
                    
                    return {
                        wordCount: words.length,
                        headingStructure,
                        images,
                        links,
                        readability: {
                            avgWordsPerSentence,
                            paragraphCount: paragraphs.length,
                            avgParagraphLength: words.length / paragraphs.length,
                            hasSubheadings: document.querySelectorAll('h2, h3, h4').length > 0,
                            textToHtmlRatio: text.length / document.documentElement.outerHTML.length
                        },
                        contentStructure: {
                            hasFeaturedImage: !!document.querySelector('article img') || !!document.querySelector('.featured-image'),
                            hasTableOfContents: !!document.querySelector('.table-of-contents, .toc'),
                            hasLists: document.querySelectorAll('ul, ol').length,
                            hasBlockquotes: document.querySelectorAll('blockquote').length,
                            hasSchema: document.querySelectorAll('script[type="application/ld+json"]').length > 0
                        }
                    };
                });
            });
        } catch (error) {
            results.errors.push({
                section: 'contentAnalysis',
                error: error.message
            });
        }

        try {
            results.keywordAnalysis = await retry(async () => {
                return await page.evaluate(() => {
                    const text = document.body.innerText.toLowerCase();
                    const title = document.title.toLowerCase();
                    const metaDescription = document.querySelector('meta[name="description"]')?.content.toLowerCase();
                    
                    const words = text.split(/\W+/);
                    const wordFrequency = {};
                    words.forEach(word => {
                        if (word.length > 3) {
                            wordFrequency[word] = (wordFrequency[word] || 0) + 1;
                        }
                    });

                    const topKeywords = Object.entries(wordFrequency)
                        .sort(([,a], [,b]) => b - a)
                        .slice(0, 10)
                        .map(([word, count]) => ({
                            word,
                            count,
                            inTitle: title.includes(word),
                            inMetaDescription: metaDescription?.includes(word),
                            inHeadings: Array.from(document.querySelectorAll('h1,h2,h3'))
                                .some(h => h.textContent.toLowerCase().includes(word)),
                            density: (count / words.length * 100).toFixed(2)
                        }));

                    return {
                        topKeywords,
                        keywordDensity: {
                            title: getWordFrequency(title),
                            metaDescription: getWordFrequency(metaDescription),
                            headings: getWordFrequency(Array.from(document.querySelectorAll('h1,h2,h3'))
                                .map(h => h.textContent).join(' '))
                        }
                    };

                    function getWordFrequency(text) {
                        if (!text) return {};
                        const words = text.toLowerCase().split(/\W+/);
                        const freq = {};
                        words.forEach(word => {
                            if (word.length > 3) {
                                freq[word] = (freq[word] || 0) + 1;
                            }
                        });
                        return freq;
                    }
                });
            });
        } catch (error) {
            results.errors.push({
                section: 'keywordAnalysis',
                error: error.message
            });
        }

        try {
            results.technical = await retry(async () => {
                return await page.evaluate(() => {
                    return {
                        mobileFriendly: {
                            viewport: !!document.querySelector('meta[name="viewport"]'),
                            responsiveImages: Array.from(document.querySelectorAll('img')).every(img => img.complete && img.naturalWidth !== 0),
                            touchElements: Array.from(document.querySelectorAll('button, a, input')).every(el => {
                                const rect = el.getBoundingClientRect();
                                return rect.width >= 44 && rect.height >= 44;
                            })
                        },
                        structured: {
                            hasSchema: document.querySelectorAll('script[type="application/ld+json"]').length > 0,
                            schemas: Array.from(document.querySelectorAll('script[type="application/ld+json"]')).map(script => {
                                try {
                                    return JSON.parse(script.textContent);
                                } catch (e) {
                                    return null;
                                }
                            }).filter(Boolean)
                        },
                        pagination: {
                            hasNext: !!document.querySelector('link[rel="next"]'),
                            hasPrev: !!document.querySelector('link[rel="prev"]'),
                            hasPagination: !!document.querySelector('.pagination, .pager, nav[role="navigation"]')
                        }
                    };
                });
            });
        } catch (error) {
            results.errors.push({
                section: 'technical',
                error: error.message
            });
        }

        // Calculate enhanced SEO score with error handling
        try {
            const seoScore = calculateEnhancedSEOScore(results);
            results.seoScore = seoScore;
        } catch (error) {
            results.errors.push({
                section: 'seoScore',
                error: error.message
            });
        }

        return {
            success: true,
            data: results,
            summary: {
                overallScore: results.seoScore?.score || 0,
                scoreBreakdown: results.seoScore?.breakdown || {},
                criticalIssues: results.seoScore ? getAllCriticalIssues(results.seoScore.breakdown) : [],
                recommendations: results.seoScore ? generateRecommendations(results.seoScore.breakdown) : [],
                errors: results.errors
            }
        };

    } catch (error) {
        return {
            success: false,
            error: {
                message: error.message,
                stack: error.stack
            }
        };
    } finally {
        if (page) {
            try {
                await page.close();
            } catch (error) {
                console.error('Error closing page:', error);
            }
        }
        if (browser) {
            try {
                await browser.close();
            } catch (error) {
                console.error('Error closing browser:', error);
            }
        }
    }
}

// Helper function to extract critical issues
function getAllCriticalIssues(breakdown) {
    try {
        const critical = [];
        if (!breakdown) return critical;
        
        Object.values(breakdown).forEach(category => {
            if (category && category.percentage < 50 && Array.isArray(category.issues)) {
                category.issues.forEach(issue => {
                    if (issue) critical.push(issue);
                });
            }
        });
        return critical;
    } catch (error) {
        console.error('Error in getAllCriticalIssues:', error);
        return [];
    }
}

// Helper function to generate prioritized action items
function generateRecommendations(breakdown) {
    try {
        const recommendations = [];
        
        if (!breakdown) return recommendations;

        // Title improvements
        if (breakdown.title?.percentage < 70) {
            recommendations.push({
                category: 'Title',
                priority: 'High',
                issue: breakdown.title.recommendation
            });
        }
        
        // Meta description improvements
        if (breakdown.meta?.percentage < 70) {
            recommendations.push({
                category: 'Meta Description',
                priority: 'High',
                issue: breakdown.meta.recommendation
            });
        }
        
        // Content improvements
        if (breakdown.content?.percentage < 70) {
            const contentIssues = breakdown.content.issues;
            if (Array.isArray(contentIssues) && contentIssues.length > 0) {
                recommendations.push({
                    category: 'Content',
                    priority: 'Medium',
                    issue: contentIssues[0]
                });
            }
        }
        
        // Technical improvements
        if (breakdown.technical?.percentage < 70) {
            const technicalIssues = breakdown.technical.issues;
            if (Array.isArray(technicalIssues) && technicalIssues.length > 0) {
                recommendations.push({
                    category: 'Technical',
                    priority: 'High',
                    issue: technicalIssues[0]
                });
            }
        }
        
        return recommendations;
    } catch (error) {
        console.error('Error in generateRecommendations:', error);
        return [];
    }
}

function calculateEnhancedSEOScore(results) {
    try {
        let score = 0;
        let total = 0;
        const breakdown = {};

        if (!results) throw new Error('No results provided');

        // Title optimization (15 points)
        const titleScore = calculateTitleScore(results.basicSEO);
        score += titleScore.score;
        total += titleScore.total;
        breakdown.title = titleScore;

        // Meta description optimization (10 points)
        const metaScore = calculateMetaScore(results.basicSEO);
        score += metaScore.score;
        total += metaScore.total;
        breakdown.meta = metaScore;

        // Keyword optimization (25 points)
        const keywordScore = calculateKeywordScore(results.keywordAnalysis);
        score += keywordScore.score;
        total += keywordScore.total;
        breakdown.keywords = keywordScore;

        // Content optimization (25 points)
        const contentScore = calculateContentScore(results.contentAnalysis);
        score += contentScore.score;
        total += contentScore.total;
        breakdown.content = contentScore;

        // Technical optimization (15 points)
        const technicalScore = calculateTechnicalScore(results.technical);
        score += technicalScore.score;
        total += technicalScore.total;
        breakdown.technical = technicalScore;

        // URL structure (10 points)
        const urlScore = calculateUrlScore(results.basicSEO?.urlStructure);
        score += urlScore.score;
        total += urlScore.total;
        breakdown.url = urlScore;

        const finalScore = total > 0 ? Math.round((score / total) * 100) : 0;

        return {
            score: finalScore,
            breakdown,
            recommendations: generateRecommendations(breakdown)
        };
    } catch (error) {
        console.error('Error in calculateEnhancedSEOScore:', error);
        return {
            score: 0,
            breakdown: {},
            recommendations: [],
            error: error.message
        };
    }
}

function calculateTitleScore(basicSEO) {
    try {
        let score = 0;
        const total = 25;
        const issues = [];
        const recommendation = 'Optimize title length and include relevant keywords';

        if (basicSEO?.title) {
            // Length check (40-60 chars optimal)
            if (basicSEO.titleLength >= 40 && basicSEO.titleLength <= 60) {
                score += 10;
            } else {
                issues.push(`Title length (${basicSEO.titleLength}) outside optimal range of 40-60 characters`);
            }

            // Basic keyword presence check
            if (basicSEO.title.toLowerCase().includes('keyword')) {
                score += 15;
            } else {
                issues.push('Missing target keyword in title');
            }
        } else {
            issues.push('Missing title tag');
        }

        return {
            score,
            total,
            percentage: Math.round((score / total) * 100),
            issues,
            recommendation
        };
    } catch (error) {
        console.error('Error in calculateTitleScore:', error);
        return {
            score: 0,
            total: 25,
            percentage: 0,
            issues: ['Error calculating title score'],
            recommendation: 'Error in title analysis'
        };
    }
}

function calculateMetaScore(basicSEO) {
    try {
        let score = 0;
        const total = 20;
        const issues = [];
        const recommendation = 'Optimize meta description length and include relevant keywords';

        if (basicSEO?.metaDescription) {
            // Length check (120-160 chars optimal)
            if (basicSEO.metaDescriptionLength >= 120 && basicSEO.metaDescriptionLength <= 160) {
                score += 10;
            } else {
                issues.push(`Meta description length (${basicSEO.metaDescriptionLength}) outside optimal range of 120-160 characters`);
            }

            // Basic keyword presence check
            if (basicSEO.metaDescription.toLowerCase().includes('keyword')) {
                score += 10;
            } else {
                issues.push('Missing target keyword in meta description');
            }
        } else {
            issues.push('Missing meta description');
        }

        return {
            score,
            total,
            percentage: Math.round((score / total) * 100),
            issues,
            recommendation
        };
    } catch (error) {
        console.error('Error in calculateMetaScore:', error);
        return {
            score: 0,
            total: 20,
            percentage: 0,
            issues: ['Error calculating meta score'],
            recommendation: 'Error in meta description analysis'
        };
    }
}

function calculateKeywordScore(keywordAnalysis) {
    try {
        let score = 0;
        const total = 25;
        const issues = [];
        const recommendation = 'Optimize keyword density and placement';

        if (keywordAnalysis?.topKeywords?.length > 0) {
            const mainKeyword = keywordAnalysis.topKeywords[0];
            if (mainKeyword) {
                const density = parseFloat(mainKeyword.density);
                if (!isNaN(density) && density >= 0.5 && density <= 2.5) {
                    score += 15;
                } else {
                    issues.push(`Keyword density (${mainKeyword.density}%) outside optimal range of 0.5-2.5%`);
                }

                if (mainKeyword.inTitle && mainKeyword.inMetaDescription) {
                    score += 10;
                } else {
                    issues.push('Main keyword missing from title or meta description');
                }
            }
        } else {
            issues.push('No keyword data available');
        }

        return {
            score,
            total,
            percentage: Math.round((score / total) * 100),
            issues,
            recommendation
        };
    } catch (error) {
        console.error('Error in calculateKeywordScore:', error);
        return {
            score: 0,
            total: 25,
            percentage: 0,
            issues: ['Error calculating keyword score'],
            recommendation: 'Error in keyword analysis'
        };
    }
}

function calculateContentScore(contentAnalysis) {
    try {
        let score = 0;
        const total = 25;
        const issues = [];
        const recommendation = 'Improve content structure and readability';

        if (contentAnalysis) {
            // Word count check (minimum 300 words)
            if (contentAnalysis.wordCount >= 300) {
                score += 5;
            } else {
                issues.push(`Content length (${contentAnalysis.wordCount} words) below recommended minimum of 300 words`);
            }

            // Heading structure check
            if (contentAnalysis.headingStructure?.h1?.count === 1) {
                score += 5;
            } else {
                issues.push(`Incorrect number of H1 tags (${contentAnalysis.headingStructure?.h1?.count || 0})`);
            }

            // Image optimization check
            if (Array.isArray(contentAnalysis.images) && contentAnalysis.images.length > 0) {
                const altTextPercentage = contentAnalysis.images.filter(img => img.hasAlt).length / contentAnalysis.images.length;
                if (altTextPercentage >= 0.8) {
                    score += 5;
                } else {
                    issues.push('Missing alt text on images');
                }
            }

            // Readability check
            if (contentAnalysis.readability?.avgWordsPerSentence <= 20) {
                score += 5;
            } else {
                issues.push('Sentences too long for optimal readability');
            }

            // Internal linking check
            if (Array.isArray(contentAnalysis.links)) {
                const internalLinks = contentAnalysis.links.filter(link => link.isInternal);
                if (internalLinks.length >= 2) {
                    score += 5;
                } else {
                    issues.push('Insufficient internal linking');
                }
            }
        } else {
            issues.push('No content analysis data available');
        }

        return {
            score,
            total,
            percentage: Math.round((score / total) * 100),
            issues,
            recommendation
        };
    } catch (error) {
        console.error('Error in calculateContentScore:', error);
        return {
            score: 0,
            total: 25,
            percentage: 0,
            issues: ['Error calculating content score'],
            recommendation: 'Error in content analysis'
        };
    }
}

function calculateTechnicalScore(technical) {
    try {
        let score = 0;
        const total = 15;
        const issues = [];
        const recommendation = 'Address technical SEO issues';

        if (technical) {
            // Mobile friendliness
            if (technical.mobileFriendly) {
                if (technical.mobileFriendly.viewport) score += 3;
                if (technical.mobileFriendly.responsiveImages) score += 3;
                if (technical.mobileFriendly.touchElements) score += 3;
            } else {
                issues.push('Mobile optimization issues detected');
            }

            // Structured data
            if (technical.structured?.hasSchema) {
                score += 3;
            } else {
                issues.push('Missing structured data');
            }

            // Pagination
            if (technical.pagination?.hasNext || technical.pagination?.hasPrev) {
                score += 3;
            } else {
                issues.push('Pagination not properly implemented');
            }
        } else {
            issues.push('No technical analysis data available');
        }

        return {
            score,
            total,
            percentage: Math.round((score / total) * 100),
            issues,
            recommendation
        };
    } catch (error) {
        console.error('Error in calculateTechnicalScore:', error);
        return {
            score: 0,
            total: 15,
            percentage: 0,
            issues: ['Error calculating technical score'],
            recommendation: 'Error in technical analysis'
        };
    }
}

function calculateUrlScore(urlStructure) {
    try {
        let score = 0;
        const total = 10;
        const issues = [];
        const recommendation = 'Optimize URL structure';

        if (urlStructure) {
            // URL length check
            if (urlStructure.length <= 100) {
                score += 4;
            } else {
                issues.push('URL too long');
            }

            // Segment count check
            if (urlStructure.segments <= 3) {
                score += 3;
            } else {
                issues.push('Too many URL segments');
            }

            // Clean URL check
            if (urlStructure.isClean) {
                score += 3;
            } else {
                issues.push('URL contains query parameters');
            }
        } else {
            issues.push('No URL structure data available');
        }

        return {
            score,
            total,
            percentage: Math.round((score / total) * 100),
            issues,
            recommendation
        };
    } catch (error) {
        console.error('Error in calculateUrlScore:', error);
        return {
            score: 0,
            total: 10,
            percentage: 0,
            issues: ['Error calculating URL score'],
            recommendation: 'Error in URL analysis'
        };
    }
}

// Process handling for direct execution
process.on('unhandledRejection', (reason, promise) => {
    console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

process.on('uncaughtException', (error) => {
    console.error('Uncaught Exception:', error);
    process.exit(1);
});

// If running directly from command line
if (require.main === module) {
    const url = process.argv[2];
    if (!url) {
        console.error('Please provide a URL to analyze');
        console.log('Usage: node seo-analyzer.js https://example.com');
        process.exit(1);
    }
    
    analyzeSEO(url)
        .then(results => console.log(JSON.stringify(results, null, 2)))
        .catch(error => {
            console.error(JSON.stringify({
                success: false,
                error: {
                    message: error.message,
                    stack: error.stack
                }
            }, null, 2));
            process.exit(1);
        });
}

module.exports = analyzeSEO;