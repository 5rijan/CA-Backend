const puppeteer = require('puppeteer');

const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function analyzeWebsiteCreative(url) {
    if (!url.startsWith('http')) {
        url = 'https://' + url;
    }

    const browser = await puppeteer.launch({
        headless: 'new'
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(30000);

    try {
        await page.coverage.startCSSCoverage();
        await page.setViewport({ width: 1920, height: 1080 });
        await page.goto(url, { waitUntil: ['domcontentloaded'] });
        await page.waitForSelector('body');
        await delay(2000);

        const websiteStats = await page.evaluate(() => {
            const stats = {
                elements: {
                    total: document.querySelectorAll('*').length,
                    inlineStyles: document.querySelectorAll('[style]').length,
                    customProperties: 0, // Will be counted in element analysis
                },
                colors: {
                    background: new Set(),
                    text: new Set(),
                    border: new Set(),
                    fill: new Set()
                },
                typography: {
                    fontFamilies: new Set(),
                    fontSizes: new Set(),
                    fontWeights: new Set(),
                    lineHeights: new Set()
                },
                layout: {
                    flexboxCount: 0,
                    gridCount: 0,
                    positioning: {
                        relative: 0,
                        absolute: 0,
                        fixed: 0,
                        sticky: 0
                    }
                },
                spacing: {
                    margins: new Set(),
                    paddings: new Set(),
                    gaps: new Set()
                },
                selectors: {
                    classes: new Set(),
                    ids: new Set(),
                    types: new Set(),
                    attributes: new Set(),
                    complex: new Set()
                },
                responsiveness: {
                    mediaQueries: new Set(),
                    viewportUnits: 0,
                    responsiveImages: 0
                },
                animations: {
                    keyframes: new Set(),
                    transitions: new Set(),
                    animatedElements: 0
                },
                styleSheets: {
                    external: 0,
                    internal: 0,
                    rules: 0
                }
            };

            // Analyze stylesheets
            Array.from(document.styleSheets).forEach(sheet => {
                try {
                    if (sheet.href) {
                        stats.styleSheets.external++;
                    } else {
                        stats.styleSheets.internal++;
                    }

                    Array.from(sheet.cssRules || []).forEach(rule => {
                        stats.styleSheets.rules++;

                        if (rule instanceof CSSStyleRule) {
                            // Selector analysis
                            const selector = rule.selectorText;
                            if (selector.includes('.')) stats.selectors.classes.add(selector);
                            if (selector.includes('#')) stats.selectors.ids.add(selector);
                            if (selector.includes('[')) stats.selectors.attributes.add(selector);
                            if (/^[a-z]+$/i.test(selector)) stats.selectors.types.add(selector);
                            if (selector.includes(':') || selector.includes('>') || selector.includes('+')) {
                                stats.selectors.complex.add(selector);
                            }
                        } else if (rule instanceof CSSMediaRule) {
                            stats.responsiveness.mediaQueries.add(rule.conditionText);
                        } else if (rule instanceof CSSKeyframesRule) {
                            stats.animations.keyframes.add(rule.name);
                        }
                    });
                } catch (e) {
                    // Cross-origin stylesheet
                }
            });

            // Analyze elements
            document.querySelectorAll('*').forEach(element => {
                const styles = window.getComputedStyle(element);

                // Colors
                const backgroundColor = styles.backgroundColor;
                const color = styles.color;
                const borderColor = styles.borderColor;

                if (backgroundColor !== 'rgba(0, 0, 0, 0)' && backgroundColor !== 'transparent') {
                    stats.colors.background.add(backgroundColor);
                }
                if (color !== 'rgb(0, 0, 0)') {
                    stats.colors.text.add(color);
                }
                if (borderColor !== 'rgb(0, 0, 0)' && styles.borderWidth !== '0px') {
                    stats.colors.border.add(borderColor);
                }

                // Typography
                if (styles.fontFamily) {
                    stats.typography.fontFamilies.add(styles.fontFamily.split(',')[0].trim());
                }
                stats.typography.fontSizes.add(styles.fontSize);
                stats.typography.fontWeights.add(styles.fontWeight);
                stats.typography.lineHeights.add(styles.lineHeight);

                // Layout
                if (styles.display === 'flex') stats.layout.flexboxCount++;
                if (styles.display === 'grid') stats.layout.gridCount++;
                
                // Positioning
                const position = styles.position;
                if (position === 'relative') stats.layout.positioning.relative++;
                if (position === 'absolute') stats.layout.positioning.absolute++;
                if (position === 'fixed') stats.layout.positioning.fixed++;
                if (position === 'sticky') stats.layout.positioning.sticky++;

                // Spacing
                if (styles.margin !== '0px') stats.spacing.margins.add(styles.margin);
                if (styles.padding !== '0px') stats.spacing.paddings.add(styles.padding);
                if (styles.gap !== 'normal') stats.spacing.gaps.add(styles.gap);

                // Animations
                if (styles.animation !== 'none' || styles.transition !== 'none') {
                    stats.animations.animatedElements++;
                    if (styles.transition !== 'none') {
                        stats.animations.transitions.add(styles.transition);
                    }
                }

                // Responsive features
                if (Array.from(styles).some(prop => 
                    styles.getPropertyValue(prop).includes('vh') || 
                    styles.getPropertyValue(prop).includes('vw'))) {
                    stats.responsiveness.viewportUnits++;
                }

                // Custom properties
                if (element.hasAttribute('style') && element.getAttribute('style').includes('--')) {
                    stats.elements.customProperties++;
                }

                // Responsive images
                if (element.tagName === 'IMG' && element.hasAttribute('srcset')) {
                    stats.responsiveness.responsiveImages++;
                }
            });

            // Convert Sets to Arrays and return
            return {
                elements: stats.elements,
                colors: {
                    background: [...stats.colors.background],
                    text: [...stats.colors.text],
                    border: [...stats.colors.border],
                    fill: [...stats.colors.fill]
                },
                typography: {
                    fontFamilies: [...stats.typography.fontFamilies],
                    fontSizes: [...stats.typography.fontSizes],
                    fontWeights: [...stats.typography.fontWeights],
                    lineHeights: [...stats.typography.lineHeights]
                },
                layout: stats.layout,
                spacing: {
                    margins: [...stats.spacing.margins],
                    paddings: [...stats.spacing.paddings],
                    gaps: [...stats.spacing.gaps]
                },
                selectors: {
                    classes: [...stats.selectors.classes],
                    ids: [...stats.selectors.ids],
                    types: [...stats.selectors.types],
                    attributes: [...stats.selectors.attributes],
                    complex: [...stats.selectors.complex]
                },
                responsiveness: {
                    mediaQueries: [...stats.responsiveness.mediaQueries],
                    viewportUnits: stats.responsiveness.viewportUnits,
                    responsiveImages: stats.responsiveness.responsiveImages
                },
                animations: {
                    keyframes: [...stats.animations.keyframes],
                    transitions: [...stats.animations.transitions],
                    animatedElements: stats.animations.animatedElements
                },
                styleSheets: stats.styleSheets
            };
        });

        // Format final output
        const finalStats = {
            url,
            timestamp: new Date().toISOString(),
            stats: {
                overview: {
                    totalElements: websiteStats.elements.total,
                    totalStyleRules: websiteStats.styleSheets.rules,
                    totalStyleSheets: websiteStats.styleSheets.external + websiteStats.styleSheets.internal
                },
                colors: {
                    uniqueBackgrounds: websiteStats.colors.background.length,
                    uniqueTextColors: websiteStats.colors.text.length,
                    uniqueBorderColors: websiteStats.colors.border.length,
                    values: websiteStats.colors
                },
                typography: {
                    uniqueFonts: websiteStats.typography.fontFamilies.length,
                    uniqueSizes: websiteStats.typography.fontSizes.length,
                    values: websiteStats.typography
                },
                layout: websiteStats.layout,
                selectors: {
                    totalClasses: websiteStats.selectors.classes.length,
                    totalIds: websiteStats.selectors.ids.length,
                    totalTypes: websiteStats.selectors.types.length,
                    totalAttributes: websiteStats.selectors.attributes.length,
                    totalComplex: websiteStats.selectors.complex.length,
                    values: websiteStats.selectors
                },
                responsiveness: {
                    totalMediaQueries: websiteStats.responsiveness.mediaQueries.length,
                    viewportUnitsUsage: websiteStats.responsiveness.viewportUnits,
                    responsiveImages: websiteStats.responsiveness.responsiveImages,
                    values: websiteStats.responsiveness
                },
                animations: {
                    totalAnimated: websiteStats.animations.animatedElements,
                    uniqueKeyframes: websiteStats.animations.keyframes.length,
                    uniqueTransitions: websiteStats.animations.transitions.length,
                    values: websiteStats.animations
                }
            }
        };

        await browser.close();
        return finalStats;

    } catch (error) {
        console.error(`Error during analysis: ${error.message}`);
        await browser.close();
        return {
            error: error.message,
            url: url,
            status: 'failed'
        };
    }
}

const url = process.argv[2];

if (!url) {
    console.error('Please provide a URL. Usage: node analyzer.js website.com');
    process.exit(1);
}

async function main() {
    try {
        const insights = await analyzeWebsiteCreative(url);
        console.log(JSON.stringify(insights, null, 2));
    } catch (error) {
        console.error('Error analyzing website:', error);
        process.exit(1);
    }
}

main();