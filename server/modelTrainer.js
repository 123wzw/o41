class AttentionModelTrainer {
  constructor(db) {
    this.db = db;
    this.currentModel = {
      version: 'v1.0.0',
      weights: {
        beta: 0.5,
        alpha: 0.3,
        theta: 0.2,
        threshold: 50
      },
      trainingSamples: 0
    };
    this.isTraining = false;
  }

  async initialize() {
    const latestModel = await this.db.getLatestModel();
    if (latestModel) {
      this.currentModel.version = latestModel.version;
      this.currentModel.trainingSamples = latestModel.sampleCount;
    }
  }

  extractFeatures(eegData) {
    if (!eegData || eegData.length === 0) {
      return null;
    }

    const features = {
      avgAttention: 0,
      minAttention: Infinity,
      maxAttention: -Infinity,
      attentionVariance: 0,
      betaRatio: 0,
      alphaRatio: 0,
      thetaRatio: 0,
      avgBeta: 0,
      avgAlpha: 0,
      avgTheta: 0
    };

    let sumAttention = 0;
    let sumSqAttention = 0;
    let sumBeta = 0, sumAlpha = 0, sumTheta = 0, sumTotal = 0;

    for (const row of eegData) {
      const attention = row.attention_index || 0;
      sumAttention += attention;
      sumSqAttention += attention * attention;
      features.minAttention = Math.min(features.minAttention, attention);
      features.maxAttention = Math.max(features.maxAttention, attention);

      const beta = row.beta_power || 0;
      const alpha = row.alpha_power || 0;
      const theta = row.theta_power || 0;
      const total = beta + alpha + theta + (row.delta_power || 0) + (row.gamma_power || 0);

      sumBeta += beta;
      sumAlpha += alpha;
      sumTheta += theta;
      sumTotal += total;
    }

    const n = eegData.length;
    features.avgAttention = sumAttention / n;
    features.attentionVariance = (sumSqAttention / n) - (features.avgAttention * features.avgAttention);

    if (sumTotal > 0) {
      features.betaRatio = sumBeta / sumTotal;
      features.alphaRatio = sumAlpha / sumTotal;
      features.thetaRatio = sumTheta / sumTotal;
    }

    features.avgBeta = sumBeta / n;
    features.avgAlpha = sumAlpha / n;
    features.avgTheta = sumTheta / n;

    return features;
  }

  async getTrainingData() {
    const annotations = await this.db.getAnnotations();
    const trainingData = [];

    for (const ann of annotations) {
      const eegData = await this.db.queryByTimeRange(ann.startTime, ann.endTime);
      if (eegData.length > 0) {
        const features = this.extractFeatures(eegData);
        if (features) {
          trainingData.push({
            features,
            label: ann.label === 'focus' ? 1 : 0,
            annotationId: ann.id
          });
        }
      }
    }

    return trainingData;
  }

  trainModel(trainingData) {
    if (trainingData.length < 2) {
      return { success: false, error: 'Need at least 2 training samples' };
    }

    const focusSamples = trainingData.filter(d => d.label === 1);
    const distractedSamples = trainingData.filter(d => d.label === 0);

    if (focusSamples.length === 0 || distractedSamples.length === 0) {
      return { success: false, error: 'Need samples from both classes (focus and distracted)' };
    }

    const focusFeatures = focusSamples.map(s => s.features);
    const distractedFeatures = distractedSamples.map(s => s.features);

    const avg = (arr, key) => arr.reduce((sum, f) => sum + f[key], 0) / arr.length;

    const focusBeta = avg(focusFeatures, 'betaRatio');
    const focusAlpha = avg(focusFeatures, 'alphaRatio');
    const focusTheta = avg(focusFeatures, 'thetaRatio');
    const focusAttention = avg(focusFeatures, 'avgAttention');

    const distBeta = avg(distractedFeatures, 'betaRatio');
    const distAlpha = avg(distractedFeatures, 'alphaRatio');
    const distTheta = avg(distractedFeatures, 'thetaRatio');
    const distAttention = avg(distractedFeatures, 'avgAttention');

    const betaDiff = focusBeta - distBeta;
    const alphaDiff = distAlpha - focusAlpha;
    const thetaDiff = distTheta - focusTheta;
    const attentionDiff = focusAttention - distAttention;

    const totalDiff = Math.abs(betaDiff) + Math.abs(alphaDiff) + Math.abs(thetaDiff) + Math.abs(attentionDiff);

    if (totalDiff === 0) {
      return { success: false, error: 'No significant difference between classes' };
    }

    const newWeights = {
      beta: Math.abs(betaDiff) / totalDiff,
      alpha: Math.abs(alphaDiff) / totalDiff,
      theta: Math.abs(thetaDiff) / totalDiff,
      threshold: (focusAttention + distAttention) / 2
    };

    let correct = 0;
    for (const sample of trainingData) {
      const prediction = this.predict(sample.features, newWeights);
      if ((prediction > 0.5 && sample.label === 1) || 
          (prediction <= 0.5 && sample.label === 0)) {
        correct++;
      }
    }
    const accuracy = correct / trainingData.length;

    const trainingLoss = 1 - accuracy;

    return {
      success: true,
      weights: newWeights,
      accuracy,
      trainingLoss,
      validationLoss: trainingLoss * 1.1,
      sampleCount: trainingData.length
    };
  }

  predict(features, weights = null) {
    const w = weights || this.currentModel.weights;
    
    const score = 
      w.beta * features.betaRatio +
      w.alpha * (1 - features.alphaRatio) +
      w.theta * (1 - features.thetaRatio) +
      (features.avgAttention / 100) * 0.3;

    return Math.max(0, Math.min(1, score));
  }

  async incrementalTraining(newAnnotationId = null) {
    if (this.isTraining) {
      return { success: false, error: 'Training already in progress' };
    }

    this.isTraining = true;
    console.log('Starting incremental model training...');

    try {
      const trainingData = await this.getTrainingData();
      
      if (trainingData.length < 2) {
        this.isTraining = false;
        return { 
          success: false, 
          error: 'Need at least 2 annotated samples for training',
          currentSampleCount: trainingData.length
        };
      }

      const result = this.trainModel(trainingData);

      if (!result.success) {
        this.isTraining = false;
        return result;
      }

      this.currentModel.weights = result.weights;
      this.currentModel.trainingSamples = result.sampleCount;

      const versionParts = this.currentModel.version.split('.');
      versionParts[2] = parseInt(versionParts[2]) + 1;
      this.currentModel.version = versionParts.join('.');

      await this.db.insertModelTraining({
        version: this.currentModel.version,
        trainingTime: Date.now(),
        sampleCount: result.sampleCount,
        accuracy: result.accuracy,
        trainingLoss: result.trainingLoss,
        validationLoss: result.validationLoss,
        status: 'completed',
        notes: newAnnotationId ? `Incremental training with annotation #${newAnnotationId}` : 'Incremental training'
      });

      console.log(`Training complete. Version: ${this.currentModel.version}, Accuracy: ${(result.accuracy * 100).toFixed(1)}%`);

      this.isTraining = false;
      return {
        success: true,
        version: this.currentModel.version,
        accuracy: result.accuracy,
        sampleCount: result.sampleCount,
        weights: result.weights
      };
    } catch (error) {
      this.isTraining = false;
      console.error('Training error:', error);
      return { success: false, error: error.message };
    }
  }

  getModelInfo() {
    return {
      version: this.currentModel.version,
      weights: this.currentModel.weights,
      trainingSamples: this.currentModel.trainingSamples,
      isTraining: this.isTraining
    };
  }
}

module.exports = AttentionModelTrainer;
