const baseController = require('../controllers/base.controller');

async function generateFunnelReportPdfBuffer(query) {
    const req = { query: { ...query } };

    return await new Promise((resolve, reject) => {
        const headers = {};

        const res = {
            headersSent: false,
            setHeader(name, value) {
                headers[name.toLowerCase()] = value;
            },
            status(code) {
                this.statusCode = code;
                return this;
            },
            json(payload) {
                this.headersSent = true;
                const error = new Error(payload?.message || 'Failed to generate funnel report PDF');
                error.payload = payload;
                error.statusCode = this.statusCode || 500;
                reject(error);
            },
            end(buffer) {
                this.headersSent = true;
                resolve({
                    buffer: Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || ''),
                    headers,
                    statusCode: this.statusCode || 200,
                });
            }
        };

        Promise.resolve(baseController.exportFunnelReportPdf(req, res)).catch(reject);
    });
}

module.exports = {
    generateFunnelReportPdfBuffer,
};