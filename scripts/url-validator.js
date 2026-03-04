const puppeteer = require('puppeteer');

async function validateUrl(url) {
    // Validate URL format first
    try {
        new URL(url);
    } catch (error) {
        return {
            isValid: false,
            error: 'Invalid URL format',
            status: null,
            hasContent: false
        };
    }

    let browser;
    try {
        // Launch browser
        browser = await puppeteer.launch({
            headless: 'new',
            args: ['--no-sandbox', '--disable-setuid-sandbox']
        });

        // Create new page
        const page = await browser.newPage();

        // Set timeout for navigation (30 seconds)
        const response = await page.goto(url, {
            waitUntil: 'networkidle0',
            timeout: 30000
        });

        // Get HTTP status code
        const status = response.status();

        // Check if page has actual content
        const bodyHandle = await page.$('body');
        const innerHTML = await page.evaluate(body => body.innerHTML, bodyHandle);
        await bodyHandle.dispose();

        // Check if there's meaningful content (more than just basic HTML structure)
        const hasContent = innerHTML.trim().length > 50;

        return {
            isValid: status >= 200 && status < 400,
            status: status,
            hasContent: hasContent,
            error: null
        };

    } catch (error) {
        return {
            isValid: false,
            error: error.message,
            status: null,
            hasContent: false
        };
    } finally {
        if (browser) {
            await browser.close();
        }
    }
}

// Example usage
async function main() {
    const urlsToTest = [
        'https://www.google.com',
        'https://this-definitely-does-not-exist-123xyz.com',
        'https://example.com',
        'not-a-valid-url'
    ];

    for (const url of urlsToTest) {
        console.log(`\nTesting URL: ${url}`);
        const result = await validateUrl(url);
        console.log(result);
    }
}

// Run the script
main().catch(console.error);