// models/Tag.js
const mongoose = require('mongoose');

const tagSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, unique: true },
  slug: { type: String, required: true, trim: true, unique: true, lowercase: true },
  articleCount: { type: Number, default: 0 },
}, { timestamps: true });

tagSchema.index({ articleCount: -1 });

module.exports = mongoose.model('Tag', tagSchema);
