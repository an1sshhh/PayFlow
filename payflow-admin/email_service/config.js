require('dotenv').config();

const config = {
    port: process.env.PORT || 4002,
    mongoDB: process.env.MONGODB_URI,
    hosted_page_url: process.env.HOSTED_PAGE_URL,
    otp_length: parseInt(process.env.OTP_LENGTH) || 6,
    encrypt_password: process.env.ENCRYPT_PASSWORD
};

module.exports = config;
