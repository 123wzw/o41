const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');

const SignalProcessor = require('./signalProcessor');
const TimeSeriesDatabase = require('./database');
const AttentionModelTrainer = require('./modelTrainer');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const PORT = process.env.PORT || 3000;
const SAMPLE_RATE = 256;
const SIMULATION_INTERVAL = 1000 / 30;

const signalProcessor = new SignalProcessor(SAMPLE_RATE);
const db = new TimeSeriesDatabase();
const modelTrainer = new AttentionModelTrainer(db);

(async () => {
  await db.waitForInit();
  await modelTrainer.initialize();
  console.log('All systems initialized successfully');
})();

app.use(express.static(path.join(__dirname, '..', 'public')));
app.use(express.json());

app.get('/api/history', async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 100;
    const data = await db.getLatestData(limit);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/stats', async (req, res) => {
  try {
    const endTime = Date.now();
    const startTime = endTime - 5 * 60 * 1000;
    const stats = await db.getAttentionStats(startTime, endTime);
    res.json(stats);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/annotations', async (req, res) => {
  try {
    const { startTime, endTime, label, note } = req.body;

    if (!startTime || !endTime || !label) {
      return res.status(400).json({ error: 'Missing required fields: startTime, endTime, label' });
    }

    if (label !== 'focus' && label !== 'distracted') {
      return res.status(400).json({ error: 'Label must be either "focus" or "distracted"' });
    }

    if (startTime >= endTime) {
      return res.status(400).json({ error: 'startTime must be before endTime' });
    }

    const eegData = await db.queryByTimeRange(startTime, endTime);
    const sampleCount = eegData.length;
    
    let avgAttention = null;
    if (sampleCount > 0) {
      avgAttention = eegData.reduce((sum, row) => sum + (row.attention_index || 0), 0) / sampleCount;
    }

    const latestModel = await db.getLatestModel();

    const annotationId = await db.insertAnnotation({
      startTime,
      endTime,
      label,
      note,
      createdAt: Date.now(),
      sampleCount,
      avgAttention,
      modelVersion: latestModel ? latestModel.version : null
    });

    const trainingPromise = modelTrainer.incrementalTraining(annotationId);

    res.json({
      success: true,
      annotationId,
      sampleCount,
      avgAttention,
      message: 'Annotation saved. Training started in background.'
    });

    trainingPromise.then((result) => {
      if (result.success) {
        console.log(`Model retrained after annotation #${annotationId}: ${result.version}`);
      } else {
        console.log(`Training after annotation #${annotationId}: ${result.error}`);
      }
    });

  } catch (err) {
    console.error('Annotation save error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/annotations', async (req, res) => {
  try {
    const { startTime, endTime, label } = req.query;
    const annotations = await db.getAnnotations(
      startTime ? parseInt(startTime) : null,
      endTime ? parseInt(endTime) : null,
      label
    );
    res.json(annotations);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/annotations/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const changes = await db.deleteAnnotation(id);
    if (changes === 0) {
      return res.status(404).json({ error: 'Annotation not found' });
    }
    res.json({ success: true, message: 'Annotation deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/annotations/stats', async (req, res) => {
  try {
    const stats = await db.getAnnotationStats();
    res.json(stats);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/train', async (req, res) => {
  try {
    const result = await modelTrainer.incrementalTraining();
    if (result.success) {
      res.json(result);
    } else {
      res.status(400).json(result);
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/model', async (req, res) => {
  try {
    const modelInfo = modelTrainer.getModelInfo();
    const latestTraining = await db.getLatestModel();
    res.json({
      current: modelInfo,
      latestTraining: latestTraining
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

wss.on('connection', (ws) => {
  console.log('New client connected');
  ws.send(JSON.stringify({ type: 'connection', status: 'connected' }));

  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);
      if (data.type === 'control') {
        console.log('Control command received:', data.command);
      }
    } catch (err) {
      console.error('Invalid message received');
    }
  });

  ws.on('close', () => {
    console.log('Client disconnected');
  });
});

function sanitizeValue(value, min, max, defaultValue) {
  if (typeof value !== 'number' || !isFinite(value)) {
    return defaultValue;
  }
  return Math.max(min, Math.min(max, value));
}

function sanitizeSpectrum(spectrum) {
  if (!spectrum || !spectrum.frequencies || !spectrum.magnitudes) {
    return { frequencies: [], magnitudes: [] };
  }
  
  const magnitudes = spectrum.magnitudes.map(m => 
    sanitizeValue(m, 0, 1e6, 0)
  );
  
  return {
    frequencies: spectrum.frequencies,
    magnitudes: magnitudes
  };
}

function sanitizeBandPowers(bandPowers) {
  if (!bandPowers) {
    return { delta: 0, theta: 0, alpha: 0, beta: 0, gamma: 0 };
  }
  
  return {
    delta: sanitizeValue(bandPowers.delta, 0, 1e12, 0),
    theta: sanitizeValue(bandPowers.theta, 0, 1e12, 0),
    alpha: sanitizeValue(bandPowers.alpha, 0, 1e12, 0),
    beta: sanitizeValue(bandPowers.beta, 0, 1e12, 0),
    gamma: sanitizeValue(bandPowers.gamma, 0, 1e12, 0)
  };
}

function broadcast(data) {
  const message = JSON.stringify(data);
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  });
}

let sampleCount = 0;
setInterval(() => {
  const rawSignal = signalProcessor.generateSimulatedEEG();
  const processedData = signalProcessor.processSignal(rawSignal);

  if (processedData) {
    const bandPowers = signalProcessor.getBandPowers(processedData.spectrum);

    const sanitizedAttention = sanitizeValue(processedData.attentionIndex, 0, 100, 50);
    const sanitizedRaw = sanitizeValue(processedData.rawSignal, -1e6, 1e6, 0);
    const sanitizedFiltered = sanitizeValue(processedData.filteredSignal, -1e6, 1e6, 0);
    const sanitizedSpectrum = sanitizeSpectrum(processedData.spectrum);
    const sanitizedBandPowers = sanitizeBandPowers(bandPowers);

    if (sampleCount % 10 === 0) {
      db.insertEEGData({
        ...processedData,
        attentionIndex: sanitizedAttention,
        rawSignal: sanitizedRaw,
        filteredSignal: sanitizedFiltered
      }, sanitizedBandPowers).catch((err) => {
        console.error('Database insert error:', err);
      });
    }

    broadcast({
      type: 'eeg_data',
      timestamp: processedData.timestamp,
      rawSignal: sanitizedRaw,
      filteredSignal: sanitizedFiltered,
      attentionIndex: sanitizedAttention,
      spectrum: sanitizedSpectrum,
      bandPowers: sanitizedBandPowers
    });

    sampleCount++;
  }
}, SIMULATION_INTERVAL);

setInterval(() => {
  db.cleanupOldData(24).then((count) => {
    if (count > 0) {
      console.log(`Cleaned up ${count} old records`);
    }
  }).catch((err) => {
    console.error('Cleanup error:', err);
  });
}, 60 * 60 * 1000);

server.listen(PORT, () => {
  console.log(`EEG Monitor Server running on http://localhost:${PORT}`);
  console.log(`WebSocket server ready`);
});

process.on('SIGINT', async () => {
  console.log('\nShutting down server...');
  await db.close();
  server.close();
  process.exit(0);
});
