// Northstar Momentum sandbox entrypoint.
// The make.fun sandbox is offline and holds no secrets. Its only job is to
// hand the grader the bind-by-receipt file that links this entry to the
// fresh predicted.gg paper-trading agent. The live bot is node/bot.mjs and
// runs on the entrant's own machine during the race window.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const source = join(botDir, 'PREDICTED.json');
const target = join(outputDir, 'PREDICTED.json');

if (!existsSync(source)) {
  console.error(`missing bind file at ${source}`);
  process.exit(1);
}
mkdirSync(outputDir, { recursive: true });
copyFileSync(source, target);
console.log('PREDICTED.json copied for grading');
