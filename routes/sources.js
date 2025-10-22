
// routes/sources.js
const express = require('express');
const router = express.Router();
const Article = require('../models/Article');

router.get('/', async (req, res) => {
  try {
    const sources = await Article.distinct('source');
    const mapped = sources.map(s => s === 'vnexpress' ? 'VnExpress' : 'Dân Trí');
    const sorted = ['Tất cả', ...mapped.filter(s => s).sort()];
    res.json(sorted);
  } catch (error) {
    console.error('Error fetching sources:', error);
    res.json(['Tất cả', 'Dân Trí', 'VnExpress']);
  }
});

module.exports = router;