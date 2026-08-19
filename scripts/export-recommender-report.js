// scripts/export-recommender-report.js

const fs = require('fs');
const path = require('path');

const parseArgs = () => {
  const args = process.argv.slice(2);
  const options = {
    input: 'models/recommender-evaluation.json',
    output: 'reports/recommender-evaluation.md'
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--input') options.input = args[++i];
    else if (arg === '--output') options.output = args[++i];
  }

  return options;
};

const formatValue = (value) => {
  if (value === null || value === undefined) return '-';
  if (typeof value === 'number') return value.toFixed(4);
  return String(value);
};

const main = () => {
  const options = parseArgs();
  if (!fs.existsSync(options.input)) {
    throw new Error(`Evaluation file not found: ${options.input}`);
  }

  const evaluation = JSON.parse(fs.readFileSync(options.input, 'utf8'));
  const metricNames = Array.from(new Set(
    evaluation.results.flatMap(result =>
      Object.keys(result).filter(key => key !== 'model')
    )
  ));

  const lines = [
    '# Recommender Evaluation',
    '',
    `Dataset: \`${evaluation.dataset}\``,
    '',
    `Two-Tower model: \`${evaluation.model_path || 'not available'}\``,
    '',
    '| Model | ' + metricNames.join(' | ') + ' |',
    '| --- | ' + metricNames.map(() => '---:').join(' | ') + ' |',
  ];

  evaluation.results.forEach(result => {
    lines.push(
      `| ${result.model} | ` +
      metricNames.map(metric => formatValue(result[metric])).join(' | ') +
      ' |'
    );
  });

  lines.push('');
  lines.push('## Notes');
  lines.push('');
  lines.push('- `rule_score_baseline`: điểm rule-based hiện tại.');
  lines.push('- `embedding_cosine_baseline`: cosine giữa user embedding và article embedding.');
  lines.push('- `two_tower`: neural recommender nếu model đã được train.');

  fs.mkdirSync(path.dirname(options.output), { recursive: true });
  fs.writeFileSync(options.output, lines.join('\n'), 'utf8');
  console.log(`Report written to ${options.output}`);
};

main();
