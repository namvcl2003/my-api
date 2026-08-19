require('dotenv').config();

const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');
const { runNotificationDigest } = require('../services/notificationDigestService');

function parseArgs() {
  const options = {
    lookbackHours: 6,
    maxArticles: 3,
    minScore: 55,
    cooldownMinutes: 60,
    dryRun: false,
    output: '',
  };
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--lookback-hours') options.lookbackHours = Number(args[++i]) || options.lookbackHours;
    else if (arg === '--max-articles') options.maxArticles = Number(args[++i]) || options.maxArticles;
    else if (arg === '--min-score') options.minScore = Number(args[++i]) || options.minScore;
    else if (arg === '--cooldown-minutes') options.cooldownMinutes = Number(args[++i]) || options.cooldownMinutes;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--output') options.output = args[++i];
  }
  return options;
}

async function main() {
  const options = parseArgs();
  if (!process.env.MONGODB_URI) {
    throw new Error('Missing MONGODB_URI in environment');
  }
  await mongoose.connect(process.env.MONGODB_URI);
  try {
    const result = await runNotificationDigest(options);
    const json = JSON.stringify(result, null, 2);
    console.log(json);
    if (options.output) {
      fs.mkdirSync(path.dirname(options.output), { recursive: true });
      fs.writeFileSync(options.output, json);
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
