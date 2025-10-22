// routes/categories.js
const express = require('express');
const router = express.Router();
const Article = require('../models/Article');

router.get('/', async (req, res) => {
  try {
    const categories = await Article.distinct('category');
    const sorted = ['Tất cả', ...categories.filter(c => c).sort()];
    res.json(sorted);
  } catch (error) {
    console.error('Error fetching categories:', error);
    const defaults = ['Tất cả', 'Xã hội', 'Thế giới', 'Kinh doanh', 'Công nghệ'];
    res.json(defaults);
  }
});

module.exports = router;