const express = require('express');
const multer = require('multer');
const Anthropic = require('@anthropic-ai/sdk');
const pdfParse = require('pdf-parse');
const { parse: csvParse } = require('csv-parse/sync');
const { v4: uuidv4 } = require('uuid');
const path = require('path');

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
const client = new Anthropic();

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// In-memory session store (keyed by sessionId)
const sessions = {};

// ── helpers ──────────────────────────────────────────────────────────────────

async function extractTextFromFile(file) {
  const mime = file.mimetype;
  if (mime === 'application/pdf' || file.originalname.endsWith('.pdf')) {
    const data = await pdfParse(file.buffer);
    return data.text;
  }
  // treat everything else as plain text / CSV
  return file.buffer.toString('utf-8');
}

function buildSystemPrompt() {
  return `You are a financial analyst assistant for Australian consumers. You analyse bank statement data and provide clear, actionable financial advice.

Your analysis covers:
1. Income sources — amounts, frequency, regularity
2. Spending categories — grouped and totalled
3. Recurring subscriptions and memberships
4. High-frequency small purchases that add up
5. Unusual or one-off expenses

When returning JSON, always use valid JSON with no markdown fences.
All dollar amounts are in AUD.
Today's date for context: ${new Date().toLocaleDateString('en-AU')}.`;
}

// ── routes ───────────────────────────────────────────────────────────────────

// Upload and parse one or more bank statements
app.post('/api/upload', upload.array('statements', 10), async (req, res) => {
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ error: 'No files uploaded.' });
    }

    const texts = await Promise.all(req.files.map(extractTextFromFile));
    const combined = texts.map((t, i) => `=== Statement ${i + 1}: ${req.files[i].originalname} ===\n${t}`).join('\n\n');

    // First pass: extract structured transaction data
    const extractionPrompt = `Analyse the following bank statement text and extract ALL transactions.

Return a JSON object with this exact structure:
{
  "transactions": [
    {
      "date": "YYYY-MM-DD",
      "description": "merchant or description",
      "amount": -12.50,
      "type": "debit" or "credit",
      "category": "one of: Food & Dining, Groceries, Transport, Fuel, Shopping, Entertainment, Streaming, Health, Insurance, Utilities, Rent/Mortgage, Loans, Transfers, Government/Tax, Income/Salary, Other Income, Other"
    }
  ],
  "accountSummary": {
    "openingBalance": 0,
    "closingBalance": 0,
    "periodStart": "YYYY-MM-DD",
    "periodEnd": "YYYY-MM-DD"
  },
  "clarificationNeeded": [
    "List any transactions or patterns where you are unsure of the category or nature and need the user to clarify. Be specific."
  ]
}

Negative amounts = money leaving the account (debits). Positive = money coming in (credits).

Bank statement data:
${combined}`;

    const extractionResponse = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 8192,
      system: buildSystemPrompt(),
      messages: [{ role: 'user', content: extractionPrompt }],
    });

    let extracted;
    try {
      const raw = extractionResponse.content[0].text.trim();
      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      extracted = JSON.parse(jsonMatch ? jsonMatch[0] : raw);
    } catch {
      return res.status(500).json({ error: 'Failed to parse transaction data from statements. Please ensure the files contain readable text.' });
    }

    const sessionId = uuidv4();
    sessions[sessionId] = {
      rawText: combined,
      extracted,
      userConfirmations: {},
    };

    res.json({
      sessionId,
      transactions: extracted.transactions,
      accountSummary: extracted.accountSummary,
      clarificationNeeded: extracted.clarificationNeeded || [],
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// User submits confirmations/clarifications
app.post('/api/confirm', async (req, res) => {
  const { sessionId, confirmations } = req.body;
  const session = sessions[sessionId];
  if (!session) return res.status(404).json({ error: 'Session not found.' });

  session.userConfirmations = confirmations || {};
  res.json({ ok: true });
});

// Generate full financial profile and recommendations
app.post('/api/analyse', async (req, res) => {
  const { sessionId } = req.body;
  const session = sessions[sessionId];
  if (!session) return res.status(404).json({ error: 'Session not found.' });

  const { extracted, userConfirmations } = session;

  const confirmationText = Object.keys(userConfirmations).length
    ? `\nUser clarifications:\n${JSON.stringify(userConfirmations, null, 2)}`
    : '';

  const analysisPrompt = `Based on the following extracted transaction data${confirmationText ? ' and user clarifications' : ''}, provide a comprehensive financial analysis.

Transaction data:
${JSON.stringify(extracted, null, 2)}
${confirmationText}

Return a JSON object with this exact structure:
{
  "financialProfile": {
    "monthlyIncome": 0,
    "monthlyExpenses": 0,
    "savingsRate": 0,
    "topIncomeSource": "description",
    "incomeFrequency": "weekly/fortnightly/monthly",
    "summary": "2-3 sentence plain English summary of their financial situation"
  },
  "spendingBreakdown": [
    {
      "category": "category name",
      "monthlyTotal": 0,
      "percentOfIncome": 0,
      "transactions": 0,
      "benchmark": "Australian average for this category as % of income",
      "status": "good/warning/high"
    }
  ],
  "subscriptions": [
    {
      "name": "service name",
      "monthlyAmount": 0,
      "annualCost": 0,
      "lastCharged": "YYYY-MM-DD"
    }
  ],
  "actionableRecommendations": [
    {
      "priority": 1,
      "category": "category name",
      "issue": "specific problem identified",
      "action": "concrete step to take",
      "potentialMonthlySaving": 0,
      "alternatives": ["list of specific cheaper alternatives if relevant"]
    }
  ],
  "incomeOpportunities": [
    {
      "suggestion": "specific suggestion to increase income",
      "potentialMonthlyIncrease": 0,
      "effort": "low/medium/high"
    }
  ]
}`;

  try {
    const response = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 8192,
      system: buildSystemPrompt(),
      messages: [{ role: 'user', content: analysisPrompt }],
    });

    const raw = response.content[0].text.trim();
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    const analysis = JSON.parse(jsonMatch ? jsonMatch[0] : raw);

    session.analysis = analysis;
    res.json(analysis);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Tax suggestions (Australian-specific)
app.post('/api/tax', async (req, res) => {
  const { sessionId } = req.body;
  const session = sessions[sessionId];
  if (!session) return res.status(404).json({ error: 'Session not found.' });

  const { extracted, analysis } = session;

  const taxPrompt = `You are an Australian tax adviser. Based on the financial data below, identify ALL legitimate tax deduction opportunities and strategies for an Australian individual taxpayer for the ${getCurrentFinancialYear()} financial year.

Reference the current ATO rules (FY${getCurrentFinancialYear()}). Be specific with dollar thresholds and ATO ruling references where relevant.

Financial data summary:
${JSON.stringify(extracted?.transactions?.slice(0, 50), null, 2)}
${analysis ? `\nMonthly income: $${analysis.financialProfile?.monthlyIncome}\nSpending breakdown: ${JSON.stringify(analysis.spendingBreakdown, null, 2)}` : ''}

Return a JSON object:
{
  "taxableIncome": {
    "estimatedAnnualIncome": 0,
    "estimatedTaxBracket": "description",
    "estimatedTaxPayable": 0,
    "estimatedMedicare": 0
  },
  "deductions": [
    {
      "category": "ATO deduction category",
      "description": "what can be claimed",
      "estimatedAmount": 0,
      "evidenceRequired": "what records/receipts to keep",
      "atoReference": "relevant ATO ruling or section",
      "foundInStatements": true or false
    }
  ],
  "superStrategies": [
    {
      "strategy": "name",
      "description": "how it works",
      "potentialTaxSaving": 0,
      "eligibility": "who qualifies"
    }
  ],
  "offsets": [
    {
      "name": "offset name",
      "description": "eligibility and amount",
      "estimatedValue": 0
    }
  ],
  "actionItems": [
    "Ordered list of specific actions to take before 30 June to maximise return"
  ],
  "disclaimer": "Standard disclaimer about seeking registered tax agent advice"
}`;

  try {
    const response = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 8192,
      system: buildSystemPrompt(),
      messages: [{ role: 'user', content: taxPrompt }],
    });

    const raw = response.content[0].text.trim();
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    const taxData = JSON.parse(jsonMatch ? jsonMatch[0] : raw);

    session.taxData = taxData;
    res.json(taxData);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ── Basiq open banking routes ─────────────────────────────────────────────────

async function getBasiqServerToken() {
  const apiKey = process.env.BASIQ_API_KEY;
  if (!apiKey) throw new Error('BASIQ_API_KEY not configured');
  const credentials = Buffer.from(`${apiKey.trim()}:`).toString('base64');
  const res = await fetch('https://au-api.basiq.io/token', {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'basiq-version': '3.0',
    },
    body: 'scope=SERVER_ACCESS&grant_type=client_credentials',
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Basiq token error ${res.status}: ${text}`);
  }
  const data = await res.json();
  return data.access_token;
}

app.post('/api/basiq/connect', async (req, res) => {
  if (!process.env.BASIQ_API_KEY) {
    return res.status(400).json({ error: 'BASIQ_API_KEY not configured' });
  }
  // Generate a throwaway email internally — no need to ask the user
  const placeholderEmail = `user-${uuidv4()}@pocketmoney.app`;
  try {
    const token = await getBasiqServerToken();

    // Create user
    const userRes = await fetch('https://au-api.basiq.io/users', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'basiq-version': '3.0',
      },
      body: JSON.stringify({ email: placeholderEmail }),
    });
    if (!userRes.ok) {
      const text = await userRes.text();
      throw new Error(`Create user error ${userRes.status}: ${text}`);
    }
    const user = await userRes.json();
    const userId = user.id;

    // Create auth link
    const authLinkRes = await fetch(`https://au-api.basiq.io/users/${userId}/auth_links`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'basiq-version': '3.0',
      },
      body: JSON.stringify({}),
    });
    if (!authLinkRes.ok) {
      const text = await authLinkRes.text();
      throw new Error(`Auth link error ${authLinkRes.status}: ${text}`);
    }
    const authLinkData = await authLinkRes.json();
    const authLink = authLinkData.links?.public || authLinkData.url || authLinkData.link;

    res.json({ authLink, userId });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/basiq/poll/:userId', async (req, res) => {
  if (!process.env.BASIQ_API_KEY) {
    return res.status(400).json({ error: 'BASIQ_API_KEY not configured' });
  }
  const { userId } = req.params;
  try {
    const token = await getBasiqServerToken();

    // Check connections
    const connRes = await fetch(`https://au-api.basiq.io/users/${userId}/connections`, {
      headers: { 'Authorization': `Bearer ${token}`, 'basiq-version': '3.0' },
    });
    if (!connRes.ok) {
      const text = await connRes.text();
      throw new Error(`Connections error ${connRes.status}: ${text}`);
    }
    const connData = await connRes.json();
    const connections = connData.data || connData.items || [];
    if (connections.length === 0) {
      return res.json({ ready: false });
    }

    // Fetch transactions
    const txRes = await fetch(`https://au-api.basiq.io/users/${userId}/transactions`, {
      headers: { 'Authorization': `Bearer ${token}`, 'basiq-version': '3.0' },
    });
    if (!txRes.ok) {
      const text = await txRes.text();
      throw new Error(`Transactions error ${txRes.status}: ${text}`);
    }
    const txData = await txRes.json();
    const rawTxs = txData.data || txData.items || [];

    // Normalise to same shape as upload flow
    const CATEGORY_MAP = {
      'food-dining': 'Food & Dining',
      'groceries': 'Groceries',
      'transport': 'Transport',
      'fuel': 'Fuel',
      'shopping': 'Shopping',
      'entertainment': 'Entertainment',
      'streaming': 'Streaming',
      'health': 'Health',
      'insurance': 'Insurance',
      'utilities': 'Utilities',
      'rent': 'Rent/Mortgage',
      'mortgage': 'Rent/Mortgage',
      'loan': 'Loans',
      'transfer': 'Transfers',
      'government': 'Government/Tax',
      'income': 'Income/Salary',
      'salary': 'Income/Salary',
    };
    function normaliseCategory(cat) {
      if (!cat) return 'Other';
      const lower = cat.toLowerCase().replace(/[^a-z-]/g, '');
      for (const [key, val] of Object.entries(CATEGORY_MAP)) {
        if (lower.includes(key)) return val;
      }
      return 'Other';
    }

    const transactions = rawTxs.map(tx => {
      const amount = parseFloat(tx.amount) || 0;
      const type = amount >= 0 ? 'credit' : 'debit';
      return {
        date: tx.postDate || tx.transactionDate || tx.date || '',
        description: tx.description || tx.merchant?.tradingName || '',
        amount: Math.abs(amount),
        type,
        category: normaliseCategory(tx.subClass?.title || tx.class?.title || tx.category),
      };
    });

    const sessionId = uuidv4();
    sessions[sessionId] = {
      rawText: `Basiq open banking data for user ${userId}`,
      extracted: { transactions, accountSummary: null, clarificationNeeded: [] },
      userConfirmations: {},
    };

    res.json({ ready: true, sessionId, transactions, clarificationNeeded: [] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

function getCurrentFinancialYear() {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  return month >= 7 ? `${year}/${year + 1}` : `${year - 1}/${year}`;
}

// Export for Vercel serverless; also listen locally when run directly
if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => console.log(`PocketMoney running on http://localhost:${PORT}`));
}

module.exports = app;
