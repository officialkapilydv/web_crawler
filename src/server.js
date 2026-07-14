'use strict';

const path = require('path');
const fs = require('fs');
const express = require('express');
const config = require('./config');
const routes = require('./routes');
const llm = require('./llm');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use('/api', routes);

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

fs.mkdirSync(config.exportsDir, { recursive: true });

app.listen(config.port, () => {
  console.log(`Product crawler running at http://localhost:${config.port}`);
  console.log(
    llm.isEnabled()
      ? `Tier-2 LLM classification: ENABLED (${llm.providerLabel()})`
      : 'Tier-2 LLM classification: disabled (rule-based only). Set LLM_ENABLED=true + GROQ_API_KEY (or ANTHROPIC_API_KEY) in .env to enable.'
  );
});
