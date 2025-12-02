// // routes/articles.js - Complete routes

// const express = require('express');
// const router = express.Router();
// const Article = require('../models/Article');

// // GET /api/articles - Lấy danh sách bài viết với filters
// router.get('/', async (req, res) => {
//   try {
//     const { category, source, search, date, page = 1, limit = 20 } = req.query;
    
//     const result = await Article.findByFilters({
//       category,
//       source,
//       search,
//       date,
//       page: parseInt(page),
//       limit: Math.min(100, parseInt(limit))
//     });
    
//     res.json({
//       articles: result.articles,
//       ...result.pagination
//     });
    
//   } catch (error) {
//     console.error('Error fetching articles:', error);
//     res.status(500).json({
//       error: 'Lỗi khi lấy danh sách bài viết',
//       message: error.message
//     });
//   }
// });

// // GET /api/articles/:id - Lấy chi tiết bài viết
// router.get('/:id', async (req, res) => {
//   try {
//     const article = await Article.findById(req.params.id);
    
//     if (!article) {
//       return res.status(404).json({
//         error: 'Không tìm thấy bài viết'
//       });
//     }
    
//     // Tăng view count (không chờ kết quả)
//     article.incrementViewCount().catch(err => 
//       console.warn('Failed to increment view:', err)
//     );
    
//     res.json(article);
    
//   } catch (error) {
//     console.error('Error fetching article:', error);
//     res.status(500).json({
//       error: 'Lỗi khi lấy bài viết',
//       message: error.message
//     });
//   }
// });

// // GET /api/articles/search/:query - Tìm kiếm bài viết
// router.get('/search/:query', async (req, res) => {
//   try {
//     const { query } = req.params;
//     const { page = 1, limit = 20, category, source } = req.query;
    
//     if (!query || query.trim().length < 2) {
//       return res.status(400).json({
//         error: 'Từ khóa tìm kiếm phải có ít nhất 2 ký tự'
//       });
//     }
    
//     const result = await Article.findByFilters({
//       search: query.trim(),
//       category,
//       source,
//       page: parseInt(page),
//       limit: Math.min(50, parseInt(limit))
//     });
    
//     res.json({
//       articles: result.articles,
//       searchTerm: query,
//       ...result.pagination
//     });
    
//   } catch (error) {
//     console.error('Error searching articles:', error);
//     res.status(500).json({
//       error: 'Lỗi khi tìm kiếm',
//       message: error.message
//     });
//   }
// });

// // POST /api/articles/batch - Lấy nhiều bài viết theo IDs
// router.post('/batch', async (req, res) => {
//   try {
//     const { ids } = req.body;
    
//     if (!Array.isArray(ids) || ids.length === 0) {
//       return res.status(400).json({
//         error: 'Danh sách ID không hợp lệ'
//       });
//     }
    
//     if (ids.length > 100) {
//       return res.status(400).json({
//         error: 'Không thể lấy quá 100 bài viết cùng lúc'
//       });
//     }
    
//     const articles = await Article.find({ _id: { $in: ids } }).lean();
//     res.json(articles);
    
//   } catch (error) {
//     console.error('Error in batch fetch:', error);
//     res.status(500).json({
//       error: 'Lỗi khi lấy danh sách bài viết',
//       message: error.message
//     });
//   }
// });

// // POST /api/articles - Tạo bài viết mới
// router.post('/', async (req, res) => {
//   try {
//     const articleData = req.body;
    
//     if (!articleData.url || !articleData.title || !articleData.source) {
//       return res.status(400).json({
//         error: 'Thiếu thông tin bắt buộc (url, title, source)'
//       });
//     }
    
//     const article = new Article(articleData);
//     await article.save();
    
//     res.status(201).json(article);
    
//   } catch (error) {
//     if (error.code === 11000) {
//       return res.status(409).json({
//         error: 'Bài viết đã tồn tại'
//       });
//     }
    
//     console.error('Error creating article:', error);
//     res.status(500).json({
//       error: 'Lỗi khi tạo bài viết',
//       message: error.message
//     });
//   }
// });

// // POST /api/articles/bulk - Tạo nhiều bài viết
// router.post('/bulk', async (req, res) => {
//   try {
//     const { articles } = req.body;
    
//     if (!Array.isArray(articles) || articles.length === 0) {
//       return res.status(400).json({
//         error: 'Danh sách bài viết không hợp lệ'
//       });
//     }
    
//     const results = { created: 0, duplicates: 0, errors: 0 };
//     const batchSize = 100;
    
//     for (let i = 0; i < articles.length; i += batchSize) {
//       const batch = articles.slice(i, i + batchSize);
      
//       try {
//         const inserted = await Article.insertMany(batch, { 
//           ordered: false,
//           rawResult: true 
//         });
//         results.created += inserted.insertedCount || batch.length;
//       } catch (error) {
//         if (error.name === 'BulkWriteError') {
//           results.created += error.result.nInserted || 0;
//           error.writeErrors?.forEach(err => {
//             if (err.code === 11000) results.duplicates++;
//             else results.errors++;
//           });
//         } else {
//           results.errors += batch.length;
//         }
//       }
//     }
    
//     res.status(201).json({
//       message: 'Bulk operation completed',
//       results,
//       total: articles.length
//     });
    
//   } catch (error) {
//     console.error('Error in bulk create:', error);
//     res.status(500).json({
//       error: 'Lỗi khi tạo nhiều bài viết',
//       message: error.message
//     });
//   }
// });

// // PUT /api/articles/:id - Cập nhật bài viết
// router.put('/:id', async (req, res) => {
//   try {
//     const updateData = req.body;
//     delete updateData._id;
//     delete updateData.crawl_timestamp;
//     delete updateData.url;
    
//     const article = await Article.findByIdAndUpdate(
//       req.params.id,
//       { $set: updateData },
//       { new: true, runValidators: true }
//     );
    
//     if (!article) {
//       return res.status(404).json({
//         error: 'Không tìm thấy bài viết'
//       });
//     }
    
//     res.json(article);
    
//   } catch (error) {
//     console.error('Error updating article:', error);
//     res.status(500).json({
//       error: 'Lỗi khi cập nhật bài viết',
//       message: error.message
//     });
//   }
// });

// // DELETE /api/articles/:id - Xóa bài viết
// router.delete('/:id', async (req, res) => {
//   try {
//     const article = await Article.findByIdAndDelete(req.params.id);
    
//     if (!article) {
//       return res.status(404).json({
//         error: 'Không tìm thấy bài viết'
//       });
//     }
    
//     res.json({
//       message: 'Đã xóa bài viết thành công',
//       deletedId: req.params.id
//     });
    
//   } catch (error) {
//     console.error('Error deleting article:', error);
//     res.status(500).json({
//       error: 'Lỗi khi xóa bài viết',
//       message: error.message
//     });
//   }
// });

// module.exports = router;

// routes/articles.js - Với Swagger/OpenAPI documentation

const express = require('express');
const router = express.Router();
const Article = require('../models/Article');

/**
 * @swagger
 * /api/articles:
 *   get:
 *     summary: Lấy danh sách bài viết
 *     tags: [Articles]
 *     parameters:
 *       - $ref: '#/components/parameters/pageParam'
 *       - $ref: '#/components/parameters/limitParam'
 *       - $ref: '#/components/parameters/categoryParam'
 *       - $ref: '#/components/parameters/sourceParam'
 *       - $ref: '#/components/parameters/searchParam'
 *       - $ref: '#/components/parameters/dateParam'
 *     responses:
 *       200:
 *         description: Danh sách bài viết thành công
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ArticleResponse'
 *       500:
 *         description: Lỗi server
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.get('/', async (req, res) => {
  try {
    const { category, source, search, date, page = 1, limit = 20, randomize } = req.query;

    // 🎲 Trang chủ (không có filter) → bật randomize để trộn bài
    const shouldRandomize = randomize === 'true' || (!category && !source && !search && !date);

    const result = await Article.findByFilters({
      category,
      source,
      search,
      date,
      page: parseInt(page),
      limit: Math.min(100, parseInt(limit)),
      randomize: shouldRandomize
    });

    res.json({
      articles: result.articles,
      ...result.pagination
    });

  } catch (error) {
    console.error('Error fetching articles:', error);
    res.status(500).json({
      error: 'Lỗi khi lấy danh sách bài viết',
      message: error.message
    });
  }
});

/**
 * @swagger
 * /api/articles/{id}:
 *   get:
 *     summary: Lấy chi tiết bài viết theo ID
 *     tags: [Articles]
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         description: Article ID
 *         schema:
 *           type: string
 *           example: 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6'
 *     responses:
 *       200:
 *         description: Chi tiết bài viết
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Article'
 *       404:
 *         description: Không tìm thấy bài viết
 *       500:
 *         description: Lỗi server
 */
router.get('/:id', async (req, res) => {
  try {
    const articleId = req.params.id;
    console.log(`📖 Fetching article: ${articleId}`);

    // ⚡ Method 1: Atomic increment + fetch
    const article = await Article.findByIdAndUpdate(
      articleId,
      { $inc: { view_count: 1 } },
      { new: true } // Trả về document SAU khi increment
    );

    if (!article) {
      console.log(`❌ Article not found: ${articleId}`);
      return res.status(404).json({
        error: 'Không tìm thấy bài viết'
      });
    }

    console.log(`✅ Article found, view_count incremented to: ${article.view_count}`);

    // Trả response với view_count đã tăng
    res.json(article);

  } catch (error) {
    console.error('❌ Error fetching article:', error);
    res.status(500).json({
      error: 'Lỗi khi lấy bài viết',
      message: error.message
    });
  }
});

/**
 * @swagger
 * /api/articles/search/{query}:
 *   get:
 *     summary: Tìm kiếm bài viết
 *     tags: [Articles]
 *     parameters:
 *       - name: query
 *         in: path
 *         required: true
 *         description: Từ khóa tìm kiếm
 *         schema:
 *           type: string
 *           example: 'công nghệ'
 *       - $ref: '#/components/parameters/pageParam'
 *       - $ref: '#/components/parameters/limitParam'
 *       - $ref: '#/components/parameters/categoryParam'
 *       - $ref: '#/components/parameters/sourceParam'
 *     responses:
 *       200:
 *         description: Kết quả tìm kiếm
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 articles:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/Article'
 *                 searchTerm:
 *                   type: string
 *                 currentPage:
 *                   type: integer
 *                 totalPages:
 *                   type: integer
 *                 total:
 *                   type: integer
 *       400:
 *         description: Từ khóa không hợp lệ
 *       500:
 *         description: Lỗi server
 */
router.get('/search/:query', async (req, res) => {
  try {
    const { query } = req.params;
    const { page = 1, limit = 20, category, source } = req.query;
    
    if (!query || query.trim().length < 2) {
      return res.status(400).json({
        error: 'Từ khóa tìm kiếm phải có ít nhất 2 ký tự'
      });
    }
    
    const result = await Article.findByFilters({
      search: query.trim(),
      category,
      source,
      page: parseInt(page),
      limit: Math.min(50, parseInt(limit))
    });
    
    res.json({
      articles: result.articles,
      searchTerm: query,
      ...result.pagination
    });
    
  } catch (error) {
    console.error('Error searching articles:', error);
    res.status(500).json({
      error: 'Lỗi khi tìm kiếm',
      message: error.message
    });
  }
});

/**
 * @swagger
 * /api/articles:
 *   post:
 *     summary: Tạo bài viết mới
 *     tags: [Articles]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/Article'
 *     responses:
 *       201:
 *         description: Tạo bài viết thành công
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Article'
 *       400:
 *         description: Dữ liệu không hợp lệ
 *       409:
 *         description: Bài viết đã tồn tại
 *       500:
 *         description: Lỗi server
 */
router.post('/', async (req, res) => {
  try {
    const articleData = req.body;
    
    if (!articleData.url || !articleData.title || !articleData.source) {
      return res.status(400).json({
        error: 'Thiếu thông tin bắt buộc (url, title, source)'
      });
    }
    
    const article = new Article(articleData);
    await article.save();
    
    res.status(201).json(article);
    
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({
        error: 'Bài viết đã tồn tại'
      });
    }
    
    console.error('Error creating article:', error);
    res.status(500).json({
      error: 'Lỗi khi tạo bài viết',
      message: error.message
    });
  }
});

/**
 * @swagger
 * /api/articles/batch:
 *   post:
 *     summary: Lấy nhiều bài viết theo IDs
 *     tags: [Articles]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               ids:
 *                 type: array
 *                 items:
 *                   type: string
 *                 example: ['id1', 'id2', 'id3']
 *     responses:
 *       200:
 *         description: Danh sách bài viết
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Article'
 *       400:
 *         description: Danh sách ID không hợp lệ
 */
router.post('/batch', async (req, res) => {
  try {
    const { ids } = req.body;
    
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({
        error: 'Danh sách ID không hợp lệ'
      });
    }
    
    if (ids.length > 100) {
      return res.status(400).json({
        error: 'Không thể lấy quá 100 bài viết cùng lúc'
      });
    }
    
    const articles = await Article.find({ _id: { $in: ids } }).lean();
    res.json(articles);
    
  } catch (error) {
    console.error('Error in batch fetch:', error);
    res.status(500).json({
      error: 'Lỗi khi lấy danh sách bài viết',
      message: error.message
    });
  }
});

/**
 * @swagger
 * /api/articles/{id}:
 *   put:
 *     summary: Cập nhật bài viết
 *     tags: [Articles]
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/Article'
 *     responses:
 *       200:
 *         description: Cập nhật thành công
 *       404:
 *         description: Không tìm thấy bài viết
 *       500:
 *         description: Lỗi server
 */
router.put('/:id', async (req, res) => {
  try {
    const updateData = req.body;
    delete updateData._id;
    delete updateData.crawl_timestamp;
    delete updateData.url;
    
    const article = await Article.findByIdAndUpdate(
      req.params.id,
      { $set: updateData },
      { new: true, runValidators: true }
    );
    
    if (!article) {
      return res.status(404).json({
        error: 'Không tìm thấy bài viết'
      });
    }
    
    res.json(article);
    
  } catch (error) {
    console.error('Error updating article:', error);
    res.status(500).json({
      error: 'Lỗi khi cập nhật bài viết',
      message: error.message
    });
  }
});

/**
 * @swagger
 * /api/articles/{id}:
 *   delete:
 *     summary: Xóa bài viết
 *     tags: [Articles]
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Xóa thành công
 *       404:
 *         description: Không tìm thấy bài viết
 *       500:
 *         description: Lỗi server
 */
router.delete('/:id', async (req, res) => {
  try {
    const article = await Article.findByIdAndDelete(req.params.id);
    
    if (!article) {
      return res.status(404).json({
        error: 'Không tìm thấy bài viết'
      });
    }
    
    res.json({
      message: 'Đã xóa bài viết thành công',
      deletedId: req.params.id
    });
    
  } catch (error) {
    console.error('Error deleting article:', error);
    res.status(500).json({
      error: 'Lỗi khi xóa bài viết',
      message: error.message
    });
  }
});

module.exports = router;