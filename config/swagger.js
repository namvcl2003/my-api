// config/swagger.js - Swagger/OpenAPI configuration

const swaggerJsdoc = require('swagger-jsdoc');

const options = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'Vietnamese News Editorial API',
      version: '1.0.0',
      description: 'Complete REST API for Vietnamese news aggregation and editorial management',
      contact: {
        name: 'API Support',
        email: 'support@example.com'
      },
      license: {
        name: 'MIT',
        url: 'https://opensource.org/licenses/MIT'
      }
    },
    servers: [
      {
        url: 'http://localhost:3000',
        description: 'Development server'
      },
      {
        url: 'http://10.0.2.2:3000',
        description: 'Android Emulator'
      }
    ],
    tags: [
      {
        name: 'Articles',
        description: 'Article management endpoints'
      },
      {
        name: 'Metadata',
        description: 'Categories, sources, and statistics'
      },
      {
        name: 'Health',
        description: 'Health check endpoints'
      }
    ],
    components: {
      schemas: {
        Article: {
          type: 'object',
          required: ['_id', 'url', 'source', 'title', 'category'],
          properties: {
            _id: {
              type: 'string',
              description: 'Unique article ID (MD5 hash of URL)',
              example: 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6'
            },
            url: {
              type: 'string',
              description: 'Original article URL',
              example: 'https://dantri.com.vn/xa-hoi/tin-tuc.htm'
            },
            source: {
              type: 'string',
              enum: ['dantri', 'vnexpress', 'vietnamnet', 'tuoitre', 'thanhnien'],
              description: 'News source',
              example: 'dantri'
            },
            title: {
              type: 'string',
              description: 'Article title',
              example: 'Tin tức công nghệ mới nhất'
            },
            summary: {
              type: 'string',
              description: 'Article summary/description',
              example: 'Tóm tắt nội dung bài viết...'
            },
            content: {
              type: 'string',
              description: 'Full article content',
              example: 'Nội dung đầy đủ của bài viết...'
            },
            author: {
              type: 'string',
              description: 'Article author',
              example: 'Phóng viên ABC'
            },
            publish_date: {
              type: 'string',
              description: 'Publication date',
              example: '2024-01-15 10:30:00'
            },
            category: {
              type: 'string',
              description: 'Article category',
              example: 'Công nghệ'
            },
            tags: {
              type: 'array',
              items: {
                type: 'string'
              },
              description: 'Article tags',
              example: ['AI', 'technology', 'innovation']
            },
            image_url: {
              type: 'string',
              description: 'Featured image URL',
              example: 'https://example.com/image.jpg'
            },
            view_count: {
              type: 'string',
              description: 'View count',
              example: '1523'
            },
            crawl_timestamp: {
              type: 'string',
              description: 'When article was crawled',
              example: '2024-01-15 10:35:00'
            }
          }
        },
        ArticleResponse: {
          type: 'object',
          properties: {
            articles: {
              type: 'array',
              items: {
                $ref: '#/components/schemas/Article'
              }
            },
            currentPage: {
              type: 'integer',
              example: 1
            },
            totalPages: {
              type: 'integer',
              example: 10
            },
            total: {
              type: 'integer',
              example: 200
            },
            hasMore: {
              type: 'boolean',
              example: true
            }
          }
        },
        Stats: {
          type: 'object',
          properties: {
            totalArticles: {
              type: 'integer',
              example: 500
            },
            totalViews: {
              type: 'integer',
              example: 0
            },
            topCategory: {
              type: 'string',
              example: 'Công nghệ'
            },
            todayArticles: {
              type: 'integer',
              example: 25
            },
            sourceBreakdown: {
              type: 'object',
              additionalProperties: {
                type: 'integer'
              },
              example: {
                'Dân Trí': 250,
                'VnExpress': 250
              }
            },
            categoryBreakdown: {
              type: 'object',
              additionalProperties: {
                type: 'integer'
              },
              example: {
                'Công nghệ': 100,
                'Kinh doanh': 80
              }
            }
          }
        },
        Error: {
          type: 'object',
          properties: {
            error: {
              type: 'string',
              example: 'Lỗi máy chủ nội bộ'
            },
            message: {
              type: 'string',
              example: 'Chi tiết lỗi'
            },
            code: {
              type: 'string',
              example: 'ERROR_CODE'
            }
          }
        }
      },
      parameters: {
        pageParam: {
          name: 'page',
          in: 'query',
          description: 'Page number',
          required: false,
          schema: {
            type: 'integer',
            default: 1,
            minimum: 1
          }
        },
        limitParam: {
          name: 'limit',
          in: 'query',
          description: 'Items per page',
          required: false,
          schema: {
            type: 'integer',
            default: 20,
            minimum: 1,
            maximum: 100
          }
        },
        categoryParam: {
          name: 'category',
          in: 'query',
          description: 'Filter by category',
          required: false,
          schema: {
            type: 'string',
            example: 'Công nghệ'
          }
        },
        sourceParam: {
          name: 'source',
          in: 'query',
          description: 'Filter by source',
          required: false,
          schema: {
            type: 'string',
            enum: [
              'dantri', 'vnexpress', 'vietnamnet', 'tuoitre', 'thanhnien',
              'Dân Trí', 'VnExpress', 'Vietnamnet', 'Tuổi Trẻ', 'Thanh Niên'
            ]
          }
        },
        searchParam: {
          name: 'search',
          in: 'query',
          description: 'Search term',
          required: false,
          schema: {
            type: 'string',
            example: 'artificial intelligence'
          }
        },
        dateParam: {
          name: 'date',
          in: 'query',
          description: 'Date filter',
          required: false,
          schema: {
            type: 'string',
            enum: ['today', 'week', 'month', 'all'],
            default: 'all'
          }
        }
      }
    }
  },
  apis: ['./routes/*.js', './server.js']
};

const swaggerSpec = swaggerJsdoc(options);

module.exports = swaggerSpec;
