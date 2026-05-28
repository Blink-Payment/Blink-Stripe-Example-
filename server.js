require('dotenv').config();
const express = require('express');
const axios = require('axios');

const app = express();
app.use(express.json());

// Deny dot files (.env, .gitignore, etc.) and directory listings.
app.use(express.static('.', { dotfiles: 'deny', index: false }));

const BLINK_BASE_URL = 'https://secure.blinkpayment.co.uk';

// --- Simple in-memory rate limiter ---
// Prevents the /payment-intent endpoint being hammered to generate unlimited intents.
const rateLimitMap = new Map();

function rateLimit(windowMs, max) {
  return (req, res, next) => {
    const key = req.ip;
    const now = Date.now();
    const record = rateLimitMap.get(key) ?? { count: 0, resetAt: now + windowMs };

    if (now > record.resetAt) {
      record.count = 0;
      record.resetAt = now + windowMs;
    }

    record.count++;
    rateLimitMap.set(key, record);

    if (record.count > max) {
      return res.status(429).json({ error: 'Too many requests. Please try again later.' });
    }

    next();
  };
}

// Access tokens are short-lived Blink server credentials — they must never leave the backend.
// getBlinkAccessToken() is intentionally not exposed via any route.
async function getBlinkAccessToken() {
  const response = await axios.post(`${BLINK_BASE_URL}/api/pay/v1/tokens`, {
    api_key: process.env.BLINK_API_KEY,
    secret_key: process.env.BLINK_SECRET_KEY,
    payment_api_status: true,
    send_blink_receipt: false,
    address_postcode_required: true,
    enable_moto_payments: true
  });
  return response.data;
}

// 10 requests per IP per 15 minutes
app.post('/payment-intent', rateLimit(15 * 60 * 1000, 10), async (req, res) => {
  try {
    const { access_token } = await getBlinkAccessToken();

    const response = await axios.post(
      `${BLINK_BASE_URL}/api/pay/v1/intents`,
      {
        transaction_type: 'SALE',
        payment_type: 'credit-card',
        amount: 10, // fixed to 10, replace with your logic in live scenario
        currency: process.env.CURRENCY || 'GBP',
        return_url: process.env.RETURN_URL,
        notification_url: process.env.NOTIFICATION_URL
      },
      {
        headers: { Authorization: `Bearer ${access_token}` },
      }
    );

    // Whitelist only the fields the frontend needs.
    // Never forward response.data wholesale — the full Blink response may contain
    // internal fields that should not be visible to the browser.
    const { element, amount: intentAmount, currency } = response.data;
    res.json({ element, amount: intentAmount, currency });

  } catch (err) {
    const status = err.response?.status ?? 500;
    // Never echo raw Blink error bodies to the client — log server-side only.
    console.error('Blink API error:', err.response?.data ?? err.message);
    const userMessages = {
      401: 'Payment authentication failed. Please contact support.',
      422: 'Invalid payment details. Please check your configuration.',
      429: 'Too many requests. Please try again later.',
    };
    const userMessage = userMessages[status] ?? 'Something went wrong. Please try again.';
    res.status(status).json({ error: userMessage });
  }
});

app.get('/', (req, res) => res.sendFile('index.html', { root: '.' }));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
