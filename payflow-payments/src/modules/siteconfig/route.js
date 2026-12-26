const { Router } = require('express');

const siteConfig = require('./controller');

const router = Router();

router.get('/images/fevicon.png', siteConfig.readFeviconimage);
router.get('/images/logo.png', siteConfig.readLogoimage);
router.get('/images/preview/:model/:name/:id', siteConfig.readimageFromDB);
router.get('/images/merchant/:id/logo.png', siteConfig.readMerchantLogo);
module.exports = router;
