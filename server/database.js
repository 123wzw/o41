const sqlite3 = require('sqlite3').verbose();
const path = require('path');

class TimeSeriesDatabase {
  constructor(dbPath = path.join(__dirname, '..', 'eeg_data.db')) {
    this.initPromise = new Promise((resolve, reject) => {
      this.db = new sqlite3.Database(dbPath, (err) => {
        if (err) {
          console.error('Database connection error:', err.message);
          reject(err);
        } else {
          console.log('Connected to EEG time-series database');
          this.initTables().then(resolve).catch(reject);
        }
      });
    });
  }

  async waitForInit() {
    return this.initPromise;
  }

  initTables() {
    return new Promise((resolve, reject) => {
      const createEEGTableSql = `
        CREATE TABLE IF NOT EXISTS eeg_data (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          timestamp INTEGER NOT NULL,
          raw_signal REAL,
          filtered_signal REAL,
          attention_index REAL,
          delta_power REAL,
          theta_power REAL,
          alpha_power REAL,
          beta_power REAL,
          gamma_power REAL
        )
      `;

      const createAnnotationTableSql = `
        CREATE TABLE IF NOT EXISTS annotations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          start_time INTEGER NOT NULL,
          end_time INTEGER NOT NULL,
          label TEXT NOT NULL CHECK(label IN ('focus', 'distracted')),
          note TEXT,
          created_at INTEGER NOT NULL,
          sample_count INTEGER DEFAULT 0,
          avg_attention REAL,
          model_version TEXT
        )
      `;

      const createModelTableSql = `
        CREATE TABLE IF NOT EXISTS model_training (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          version TEXT NOT NULL,
          training_time INTEGER NOT NULL,
          sample_count INTEGER DEFAULT 0,
          accuracy REAL,
          training_loss REAL,
          validation_loss REAL,
          status TEXT DEFAULT 'completed',
          notes TEXT
        )
      `;

      let pending = 3;
      let hasError = false;

      const checkDone = (err) => {
        if (err && !hasError) {
          hasError = true;
          reject(err);
        }
        pending--;
        if (pending === 0 && !hasError) {
          resolve();
        }
      };

      this.db.run(createEEGTableSql, (err) => {
        if (err) {
          console.error('Error creating EEG table:', err.message);
          checkDone(err);
          return;
        }
        this.db.run(`CREATE INDEX IF NOT EXISTS idx_timestamp ON eeg_data(timestamp)`, checkDone);
      });

      this.db.run(createAnnotationTableSql, (err) => {
        if (err) {
          console.error('Error creating annotations table:', err.message);
          checkDone(err);
          return;
        }
        this.db.run(`CREATE INDEX IF NOT EXISTS idx_annotation_time ON annotations(start_time, end_time)`, () => {
          this.db.run(`CREATE INDEX IF NOT EXISTS idx_annotation_label ON annotations(label)`, checkDone);
        });
      });

      this.db.run(createModelTableSql, (err) => {
        if (err) {
          console.error('Error creating model training table:', err.message);
          checkDone(err);
          return;
        }
        checkDone();
      });
    });
  }

  insertEEGData(data, bandPowers) {
    return new Promise((resolve, reject) => {
      const sql = `
        INSERT INTO eeg_data (
          timestamp, raw_signal, filtered_signal, attention_index,
          delta_power, theta_power, alpha_power, beta_power, gamma_power
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;

      this.db.run(sql, [
        data.timestamp,
        data.rawSignal,
        data.filteredSignal,
        data.attentionIndex,
        bandPowers.delta,
        bandPowers.theta,
        bandPowers.alpha,
        bandPowers.beta,
        bandPowers.gamma
      ], function(err) {
        if (err) {
          reject(err);
        } else {
          resolve(this.lastID);
        }
      });
    });
  }

  queryByTimeRange(startTime, endTime) {
    return new Promise((resolve, reject) => {
      const sql = `
        SELECT * FROM eeg_data
        WHERE timestamp >= ? AND timestamp <= ?
        ORDER BY timestamp ASC
      `;

      this.db.all(sql, [startTime, endTime], (err, rows) => {
        if (err) {
          reject(err);
        } else {
          resolve(rows);
        }
      });
    });
  }

  getLatestData(limit = 100) {
    return new Promise((resolve, reject) => {
      const sql = `
        SELECT * FROM eeg_data
        ORDER BY timestamp DESC
        LIMIT ?
      `;

      this.db.all(sql, [limit], (err, rows) => {
        if (err) {
          reject(err);
        } else {
          resolve(rows.reverse());
        }
      });
    });
  }

  getAttentionStats(startTime, endTime) {
    return new Promise((resolve, reject) => {
      const sql = `
        SELECT
          AVG(attention_index) as avg_attention,
          MIN(attention_index) as min_attention,
          MAX(attention_index) as max_attention,
          COUNT(*) as sample_count
        FROM eeg_data
        WHERE timestamp >= ? AND timestamp <= ?
      `;

      this.db.get(sql, [startTime, endTime], (err, row) => {
        if (err) {
          reject(err);
        } else {
          resolve(row);
        }
      });
    });
  }

  cleanupOldData(retentionHours = 24) {
    const cutoffTime = Date.now() - retentionHours * 60 * 60 * 1000;
    return new Promise((resolve, reject) => {
      const sql = `DELETE FROM eeg_data WHERE timestamp < ?`;
      this.db.run(sql, [cutoffTime], function(err) {
        if (err) {
          reject(err);
        } else {
          resolve(this.changes);
        }
      });
    });
  }

  close() {
    return new Promise((resolve, reject) => {
      this.db.close((err) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    });
  }

  insertAnnotation(annotation) {
    return new Promise((resolve, reject) => {
      const sql = `
        INSERT INTO annotations (
          start_time, end_time, label, note, created_at,
          sample_count, avg_attention, model_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `;

      this.db.run(sql, [
        annotation.startTime,
        annotation.endTime,
        annotation.label,
        annotation.note || null,
        annotation.createdAt || Date.now(),
        annotation.sampleCount || 0,
        annotation.avgAttention || null,
        annotation.modelVersion || null
      ], function(err) {
        if (err) {
          reject(err);
        } else {
          resolve(this.lastID);
        }
      });
    });
  }

  getAnnotations(startTime = null, endTime = null, label = null) {
    return new Promise((resolve, reject) => {
      let sql = `SELECT * FROM annotations WHERE 1=1`;
      const params = [];

      if (startTime) {
        sql += ` AND end_time >= ?`;
        params.push(startTime);
      }
      if (endTime) {
        sql += ` AND start_time <= ?`;
        params.push(endTime);
      }
      if (label) {
        sql += ` AND label = ?`;
        params.push(label);
      }

      sql += ` ORDER BY start_time DESC`;

      this.db.all(sql, params, (err, rows) => {
        if (err) {
          reject(err);
        } else {
          resolve(rows.map(row => ({
            id: row.id,
            startTime: row.start_time,
            endTime: row.end_time,
            label: row.label,
            note: row.note,
            createdAt: row.created_at,
            sampleCount: row.sample_count,
            avgAttention: row.avg_attention,
            modelVersion: row.model_version
          })));
        }
      });
    });
  }

  deleteAnnotation(id) {
    return new Promise((resolve, reject) => {
      const sql = `DELETE FROM annotations WHERE id = ?`;
      this.db.run(sql, [id], function(err) {
        if (err) {
          reject(err);
        } else {
          resolve(this.changes);
        }
      });
    });
  }

  getAnnotationStats() {
    return new Promise((resolve, reject) => {
      const sql = `
        SELECT
          label,
          COUNT(*) as count,
          AVG(avg_attention) as avg_attention,
          AVG(end_time - start_time) as avg_duration
        FROM annotations
        GROUP BY label
      `;

      this.db.all(sql, (err, rows) => {
        if (err) {
          reject(err);
        } else {
          resolve(rows);
        }
      });
    });
  }

  insertModelTraining(record) {
    return new Promise((resolve, reject) => {
      const sql = `
        INSERT INTO model_training (
          version, training_time, sample_count, accuracy,
          training_loss, validation_loss, status, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `;

      this.db.run(sql, [
        record.version,
        record.trainingTime || Date.now(),
        record.sampleCount || 0,
        record.accuracy || null,
        record.trainingLoss || null,
        record.validationLoss || null,
        record.status || 'completed',
        record.notes || null
      ], function(err) {
        if (err) {
          reject(err);
        } else {
          resolve(this.lastID);
        }
      });
    });
  }

  getLatestModel() {
    return new Promise((resolve, reject) => {
      const sql = `
        SELECT * FROM model_training
        ORDER BY training_time DESC
        LIMIT 1
      `;

      this.db.get(sql, (err, row) => {
        if (err) {
          reject(err);
        } else if (row) {
          resolve({
            id: row.id,
            version: row.version,
            trainingTime: row.training_time,
            sampleCount: row.sample_count,
            accuracy: row.accuracy,
            trainingLoss: row.training_loss,
            validationLoss: row.validation_loss,
            status: row.status,
            notes: row.notes
          });
        } else {
          resolve(null);
        }
      });
    });
  }
}

module.exports = TimeSeriesDatabase;
