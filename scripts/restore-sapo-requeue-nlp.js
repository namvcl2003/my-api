// scripts/restore-sapo-requeue-nlp.js
// Migration: restore summary (sapo) from raw_summary for NLP-processed articles,
// then reset ai_summary/summary_status so the NLP worker re-generates a proper
// ~300-word content summary into ai_summary.
//
// Run: node scripts/restore-sapo-requeue-nlp.js
// Add --dry-run to preview without writing.

require('dotenv').config();
const mongoose = require('mongoose');
const Article = require('../models/Article');

const MONGODB_URI = process.env.MONGODB_URI;
if (!MONGODB_URI) throw new Error('Thiếu MONGODB_URI — đặt trong file .env');

const isDryRun = process.argv.includes('--dry-run');

async function run() {
  console.log(`Mode: ${isDryRun ? 'DRY RUN (no writes)' : 'LIVE'}`);
  console.log('Connecting to MongoDB...');
  await mongoose.connect(MONGODB_URI, { dbName: 'news_database' });
  console.log('Connected.\n');

  // Step 1: Find articles where the NLP worker already ran AND raw_summary exists.
  // These are the ones whose summary field may have been overwritten.
  const candidates = await Article.find(
    {
      summary_status: 'done',
      raw_summary: { $exists: true, $ne: '' },
    },
    { _id: 1, summary: 1, raw_summary: 1, ai_summary: 1 }
  ).lean();

  console.log(`Found ${candidates.length} articles to inspect.\n`);

  let restored = 0;
  let alreadyClean = 0;

  for (const doc of candidates) {
    const sapo = (doc.raw_summary || '').trim();
    const currentSummary = (doc.summary || '').trim();

    // If summary already matches raw_summary, nothing to restore.
    if (currentSummary === sapo) {
      alreadyClean++;
      continue;
    }

    if (!isDryRun) {
      await Article.updateOne(
        { _id: doc._id },
        {
          $set: {
            summary: sapo,          // restore original sapo
            ai_summary: '',         // clear old (wrong) ai_summary
            summary_status: 'pending', // re-queue for NLP worker
            summary_model: null,
            summary_generated_at: null,
          },
        }
      );
    }

    restored++;
    if (restored <= 5 || restored % 500 === 0) {
      console.log(`[${restored}] ${doc._id}`);
      console.log(`  summary was : ${currentSummary.slice(0, 80)}...`);
      console.log(`  raw_summary : ${sapo.slice(0, 80)}...`);
    }
  }

  console.log('\n--- Summary ---');
  console.log(`Total inspected : ${candidates.length}`);
  console.log(`Already clean   : ${alreadyClean}`);
  console.log(`Restored (sapo) : ${restored}${isDryRun ? ' (dry run — no writes)' : ''}`);

  if (!isDryRun && restored > 0) {
    console.log('\nNext step: run the NLP worker to regenerate ai_summary from content:');
    console.log('  cd my-api/crawler && python nlp_worker.py');
    console.log('(It will pick up all articles with summary_status=pending)\n');
  }

  await mongoose.disconnect();
  console.log('Done.');
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
