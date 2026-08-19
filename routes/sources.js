
// routes/sources.js
const express = require('express');
const router = express.Router();
const Article = require('../models/Article');

const SOURCE_DISPLAY_NAMES = {
  dantri: 'Dân Trí',
  vnexpress: 'VnExpress',
  vietnamnet: 'Vietnamnet',
  tuoitre: 'Tuổi Trẻ',
  thanhnien: 'Thanh Niên'
};

router.get('/', async (req, res) => {
  try {
    const sources = await Article.distinct('source', Article.publishableQuery());
    const mapped = sources.map(s => SOURCE_DISPLAY_NAMES[s] || s);
    const sorted = ['Tất cả', ...mapped.filter(s => s).sort()];
    res.json(sorted);
  } catch (error) {
    console.error('Error fetching sources:', error);
    res.json(['Tất cả', 'Dân Trí', 'Thanh Niên', 'Tuổi Trẻ', 'Vietnamnet', 'VnExpress']);
  }
});

module.exports = router;
