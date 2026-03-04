const { spawn } = require('child_process');
const dns = require('dns').promises;
const https = require('https');
const whois = require('whois-json');
const path = require('path');
const tls = require('tls');

class WebAnalyzer {
    constructor() {
        this.wappyPath = path.join(__dirname, 'wappy', 'wappy.py');
    }

    async getAllHeaders(url) {
        return new Promise((resolve, reject) => {
            const req = https.get(url, (res) => {
                resolve({
                    responseHeaders: res.headers,
                    statusCode: res.statusCode,
                    httpVersion: res.httpVersion,
                    serverInfo: {
                        server: res.headers.server,
                        poweredBy: res.headers['x-powered-by'],
                        technology: res.headers['x-aspnet-version'] || res.headers['x-runtime'] || null
                    }
                });
            }).on('error', (e) => {
                resolve({});
            });

            req.setTimeout(10000, () => {
                req.destroy();
                resolve({});
            });
        });
    }

    async runCommand(command, args) {
        return new Promise((resolve, reject) => {
            const process = spawn(command, args);
            let output = '';
            let errorOutput = '';

            process.stdout.on('data', (data) => {
                output += data.toString();
            });

            process.stderr.on('data', (data) => {
                errorOutput += data.toString();
            });

            process.on('close', (code) => {
                if (code !== 0) {
                    reject(new Error(`Command failed with code ${code}: ${errorOutput}`));
                } else {
                    resolve(output);
                }
            });
        });
    }

    async runWappy(url) {
        try {
            const output = await this.runCommand('python3', [this.wappyPath, url, '-j']);
            return JSON.parse(output);
        } catch (error) {
            console.error('Error running Wappy:', error.message);
            return [];
        }
    }

    async getSSLCertificate(hostname) {
        return new Promise((resolve, reject) => {
            const options = {
                host: hostname,
                port: 443,
                method: 'GET',
                rejectUnauthorized: false,
            };

            const req = https.request(options, (res) => {
                const cert = res.socket.getPeerCertificate();
                resolve({
                    subject: cert.subject,
                    issuer: cert.issuer,
                    valid_from: cert.valid_from,
                    valid_to: cert.valid_to,
                    fingerprint: cert.fingerprint,
                    serialNumber: cert.serialNumber
                });
            });

            req.on('error', (e) => {
                resolve(null);
            });

            req.setTimeout(10000, () => {
                req.destroy();
                resolve(null);
            });

            req.end();
        });
    }

    async getServerLocation(hostname) {
        try {
            const response = await fetch(`https://ipapi.co/${hostname}/json/`);
            const data = await response.json();
            return {
                country: data.country_name,
                region: data.region,
                city: data.city,
                latitude: data.latitude,
                longitude: data.longitude,
                isp: data.org
            };
        } catch (error) {
            return null;
        }
    }

    async getSecurityAnalysis(url, headers) {
        const securityChecks = {
            headers: {
                'Content-Security-Policy': headers['content-security-policy'] || 'Not Set',
                'Strict-Transport-Security': headers['strict-transport-security'] || 'Not Set',
                'X-Content-Type-Options': headers['x-content-type-options'] || 'Not Set',
                'X-Frame-Options': headers['x-frame-options'] || 'Not Set',
                'X-XSS-Protection': headers['x-xss-protection'] || 'Not Set',
                'Referrer-Policy': headers['referrer-policy'] || 'Not Set',
                'Feature-Policy': headers['feature-policy'] || 'Not Set',
                'Permissions-Policy': headers['permissions-policy'] || 'Not Set',
                'Cross-Origin-Embedder-Policy': headers['cross-origin-embedder-policy'] || 'Not Set',
                'Cross-Origin-Opener-Policy': headers['cross-origin-opener-policy'] || 'Not Set',
                'Cross-Origin-Resource-Policy': headers['cross-origin-resource-policy'] || 'Not Set'
            },
            serverInfo: {
                server: headers.server,
                powered_by: headers['x-powered-by'],
                aspnet_version: headers['x-aspnet-version'],
                request_id: headers['x-request-id'],
                correlation_id: headers['x-correlation-id'],
                runtime: headers['x-runtime']
            }
        };

        return securityChecks;
    }

    async getDetailedDNSRecords(hostname) {
        try {
            const [a, aaaa, mx, ns, txt, soa, cname, ptr, srv] = await Promise.all([
                dns.resolve(hostname, 'A').catch(() => []),
                dns.resolve(hostname, 'AAAA').catch(() => []),
                dns.resolve(hostname, 'MX').catch(() => []),
                dns.resolve(hostname, 'NS').catch(() => []),
                dns.resolve(hostname, 'TXT').catch(() => []),
                dns.resolve(hostname, 'SOA').catch(() => null),
                dns.resolve(hostname, 'CNAME').catch(() => []),
                dns.reverse(hostname).catch(() => []),
                dns.resolve(hostname, 'SRV').catch(() => [])
            ]);

            return {
                a_records: a,
                aaaa_records: aaaa,
                mx_records: mx,
                ns_records: ns,
                txt_records: txt,
                soa_record: soa,
                cname_records: cname,
                ptr_records: ptr,
                srv_records: srv
            };
        } catch (error) {
            console.error('Error getting DNS records:', error.message);
            return {};
        }
    }

    async getDetailedServerInfo(hostname) {
        try {
            const results = await Promise.all([
                this.getAllHeaders(`https://${hostname}`),
                this.getServerLocation(hostname),
                new Promise((resolve) => {
                    const socket = tls.connect(443, hostname, {
                        servername: hostname,
                    }, () => {
                        const protocol = socket.getProtocol();
                        const cipher = socket.getCipher();
                        socket.end();
                        resolve({ protocol, cipher });
                    }).on('error', () => resolve({}));
                })
            ]);

            const [headers, location, tlsInfo] = results;

            return {
                headers: headers,
                server: headers?.responseHeaders?.server || 'Unknown',
                powered_by: headers?.responseHeaders?.['x-powered-by'] || 'Unknown',
                technology_stack: headers?.serverInfo?.technology || 'Unknown',
                location: location,
                tls: tlsInfo,
                http_version: headers?.httpVersion || 'Unknown',
                status_code: headers?.statusCode || 'Unknown'
            };
        } catch (error) {
            console.error('Error getting server info:', error);
            return {
                server: 'Unknown',
                powered_by: 'Unknown',
                technology_stack: 'Unknown',
                http_version: 'Unknown',
                status_code: 'Unknown'
            };
        }
    }

    formatOutput(data) {
        if (!data) {
            return { error: 'No data available to format' };
        }

        const formattedOutput = {
            technologies: {
                detected: data.technologies?.map(tech => tech.name) || []
            },
            server_info: {
                server: data.server_info?.server || 'Unknown',
                powered_by: data.server_info?.powered_by || 'Unknown',
                technology_stack: data.server_info?.technology_stack || 'Unknown',
                http_version: data.server_info?.http_version || 'Unknown',
                status_code: data.server_info?.status_code || 'Unknown',
                tls: {
                    protocol: data.server_info?.tls?.protocol || 'Unknown',
                    cipher: data.server_info?.tls?.cipher?.name || 'Unknown'
                },
                response_headers: data.server_info?.headers?.responseHeaders || {}
            },
            ssl_certificate: data.ssl ? {
                valid_from: data.ssl.valid_from,
                valid_to: data.ssl.valid_to,
                serial_number: data.ssl.serialNumber,
                fingerprint: data.ssl.fingerprint,
                issuer: data.ssl.issuer,
                subject: data.ssl.subject
            } : null,
            security_analysis: {
                headers: data.security?.headers || {},
                server_details: data.security?.serverInfo || {}
            },
            dns_records: {
                a: data.dns?.a_records || [],
                aaaa: data.dns?.aaaa_records || [],
                mx: data.dns?.mx_records || [],
                ns: data.dns?.ns_records || [],
                txt: data.dns?.txt_records || [],
                cname: data.dns?.cname_records || [],
                ptr: data.dns?.ptr_records || [],
                srv: data.dns?.srv_records || [],
                soa: data.dns?.soa_record || null
            },
            server_location: data.server_info?.location || null,
            whois_info: data.whois ? {
                domain: {
                    name: data.whois.domainName,
                    creation_date: data.whois.creationDate,
                    updated_date: data.whois.updatedDate,
                    expiration_date: data.whois.registryExpiryDate,
                    status: data.whois.domainStatus
                },
                registrar: {
                    name: data.whois.registrar,
                    whois_server: data.whois.registrarWhoisServer,
                    url: data.whois.registrarUrl,
                    abuse_contact_email: data.whois.registrarAbuseContactEmail,
                    abuse_contact_phone: data.whois.registrarAbuseContactPhone
                },
                name_servers: data.whois.nameServers || [],
                registrant: {
                    name: data.whois.registrantName,
                    organization: data.whois.registrantOrganization,
                    country: data.whois.registrantCountry
                },
                admin_contact: {
                    name: data.whois.adminName,
                    organization: data.whois.adminOrganization,
                    email: data.whois.adminEmail
                },
                technical_contact: {
                    name: data.whois.techName,
                    organization: data.whois.techOrganization,
                    email: data.whois.techEmail
                },
                dnssec: data.whois.dnssec
            } : null
        };

        return formattedOutput;
    }

    async getSecurityHeaders(url) {
        return new Promise((resolve) => {
            const req = https.get(url, (res) => {
                const headers = {
                    'Content-Security-Policy': res.headers['content-security-policy'] || 'Not Set',
                    'Strict-Transport-Security': res.headers['strict-transport-security'] || 'Not Set',
                    'X-Content-Type-Options': res.headers['x-content-type-options'] || 'Not Set',
                    'X-Frame-Options': res.headers['x-frame-options'] || 'Not Set',
                    'X-XSS-Protection': res.headers['x-xss-protection'] || 'Not Set',
                    'Referrer-Policy': res.headers['referrer-policy'] || 'Not Set',
                    'Feature-Policy': res.headers['feature-policy'] || 'Not Set',
                    'Permissions-Policy': res.headers['permissions-policy'] || 'Not Set',
                    'Cross-Origin-Embedder-Policy': res.headers['cross-origin-embedder-policy'] || 'Not Set',
                    'Cross-Origin-Opener-Policy': res.headers['cross-origin-opener-policy'] || 'Not Set',
                    'Cross-Origin-Resource-Policy': res.headers['cross-origin-resource-policy'] || 'Not Set'
                };
                resolve({headers, allHeaders: res.headers});
            }).on('error', () => {
                resolve({headers: {}, allHeaders: {}});
            });

            req.setTimeout(10000, () => {
                req.destroy();
                resolve({headers: {}, allHeaders: {}});
            });
        });
    }

    async analyze(url) {
        const hostname = url.replace(/^https?:\/\//, '').replace(/\/$/, '');
        const fullUrl = `https://${hostname}`;

        try {
            console.time('Total Analysis Time');

            console.time('Wappy Analysis');
            const wappyResults = await this.runWappy(fullUrl);
            console.timeEnd('Wappy Analysis');

            console.time('SSL Certificate Retrieval');
            const sslCert = await this.getSSLCertificate(hostname);
            console.timeEnd('SSL Certificate Retrieval');

            console.time('Security Headers Retrieval');
            const securityInfo = await this.getSecurityHeaders(fullUrl);
            console.timeEnd('Security Headers Retrieval');

            console.time('DNS Records Retrieval');
            const dnsRecords = await this.getDetailedDNSRecords(hostname);
            console.timeEnd('DNS Records Retrieval');

            let whoisInfo;
            try {
                console.time('WHOIS Lookup');
                whoisInfo = await whois(hostname, {follow: 3, timeout: 10000});
                console.timeEnd('WHOIS Lookup');
            } catch (whoisError) {
                whoisInfo = null;
            }

            console.time('Server Info Retrieval');
            const serverInfo = await this.getDetailedServerInfo(hostname);
            console.timeEnd('Server Info Retrieval');

            const formattedData = {
                technologies: Array.isArray(wappyResults) ? wappyResults : [],
                ssl: sslCert || null,
                security: {
                    headers: (securityInfo && securityInfo.headers) ? securityInfo.headers : {},
                    serverInfo: {}
                },
                dns: dnsRecords || {},
                whois: whoisInfo || null,
                server_info: serverInfo
            };

            console.timeEnd('Total Analysis Time');
            return this.formatOutput(formattedData);

        } catch (error) {
            return { error: error.message };
        }
    }
}

// Command-line interface
if (require.main === module) {
    const url = process.argv[2];
    if (!url) {
        console.error('Please provide a URL to analyze');
        console.error('Usage: node analyzer.js <url>');
        process.exit(1);
    }

    const analyzer = new WebAnalyzer();
    analyzer.analyze(url)
        .then(result => console.log(JSON.stringify(result, null, 2)))
        .catch(error => {
            console.error('Analysis failed:', error.message);
            process.exit(1);
        });
}

module.exports = WebAnalyzer;