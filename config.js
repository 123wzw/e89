module.exports = {
  url: 'https://www.example.com',
  cookieFile: './cookies.json',
  puppeteer: {
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu'
    ],
    timeout: 30000
  },
  viewport: {
    width: 1920,
    height: 1080
  },
  waitUntil: 'networkidle0'
};
