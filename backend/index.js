import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import cors from 'cors';
import authRoutes from './routes/authRoutes.js';
import worksheetRoutes from './routes/worksheetRoutes.js';
import { checkPdfEngine, closeBrowser } from './services/pdfGenerator.js';
import { initDatabase } from './services/db.js';

const app = express();
const port = Number(process.env.PORT || 3001);

app.use(cors());
app.use(express.json({ limit: '15mb' }));

// ─── Health Check ──────────────────────────────────────────

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'worksheet-backend' });
});

// Whether PDF export works on this server and, if not, why and how to fix it. Exports a
// tiny worksheet at most once a minute, so it is safe to open after every deploy.
app.get('/api/health/pdf', async (_req, res) => {
  const status = await checkPdfEngine();
  res.status(status.ok ? 200 : 503).json(status);
});

// ─── Routes ────────────────────────────────────────────────

app.use('/api/auth', authRoutes);
app.use('/api/worksheets', worksheetRoutes);

// Requests the JSON parser rejects get a message the editor can show instead of
// Express's HTML error page (a worksheet over the size limit used to show only
// "PDF generation failed").
app.use((err, _req, res, next) => {
  if (err.type === 'entity.too.large') {
    return res.status(413).json({
      message: 'This worksheet is too large to send (over 15 MB). It probably has images pasted into the HTML; use image links instead.',
    });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'The request could not be read. Please try again.' });
  }
  return next(err);
});

// ─── Start Server (after DB init) ──────────────────────────

(async () => {
  try {
    await initDatabase();
    app.listen(port, () => {
      console.log(`Worksheet backend listening on http://localhost:${port}`);
      // Start Chrome now (downloading it if needed) and report whether PDF export works
      checkPdfEngine().then((status) => {
        if (status.ok) {
          console.log(`PDF export ready: ${status.browser} ${status.version} (${status.ms} ms)`);
        } else {
          console.error(`PDF export is NOT working: ${status.error}\nPDF export fix: ${status.hint}\nServer:`, status.server);
        }
      });
    });
  } catch (err) {
    console.error('Failed to start server:', err.message);
    process.exit(1);
  }
})();

// ─── Graceful Shutdown ─────────────────────────────────────

const shutdown = async () => {
  console.log('\nShutting down...');
  await closeBrowser();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);