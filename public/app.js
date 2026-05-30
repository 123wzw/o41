class EEGMonitor {
    constructor() {
        this.ws = null;
        this.spectrumChart = null;
        this.attentionChart = null;
        this.signalChart = null;
        this.attentionHistory = [];
        this.timestampHistory = [];
        this.signalHistory = [];
        this.maxDataPoints = 100;
        this.maxSignalPoints = 500;
        this.lastAttention = 0;

        this.annotationMode = false;
        this.isSelecting = false;
        this.selectionStart = null;
        this.selectionEnd = null;
        this.selectedLabel = null;
        this.annotations = [];

        this.init();
    }

    init() {
        this.initCharts();
        this.connectWebSocket();
        this.initAnnotationUI();
        this.loadAnnotations();
    }

    initCharts() {
        const commonOptions = {
            responsive: true,
            maintainAspectRatio: false,
            animation: { duration: 0 },
            plugins: { legend: { display: false } },
            scales: {
                x: {
                    grid: { color: 'rgba(255, 255, 255, 0.05)' },
                    ticks: { color: '#64748b' }
                },
                y: {
                    grid: { color: 'rgba(255, 255, 255, 0.05)' },
                    ticks: { color: '#64748b' }
                }
            }
        };

        const spectrumCtx = document.getElementById('spectrumChart').getContext('2d');
        this.spectrumChart = new Chart(spectrumCtx, {
            type: 'bar',
            data: {
                labels: [],
                datasets: [{
                    data: [],
                    backgroundColor: (ctx) => {
                        const idx = ctx.dataIndex;
                        const freq = idx * (256 / 512);
                        if (freq < 4) return 'rgba(139, 92, 246, 0.7)';
                        if (freq < 8) return 'rgba(59, 130, 246, 0.7)';
                        if (freq < 13) return 'rgba(16, 185, 129, 0.7)';
                        if (freq < 30) return 'rgba(245, 158, 11, 0.7)';
                        return 'rgba(239, 68, 68, 0.7)';
                    },
                    borderWidth: 0
                }]
            },
            options: {
                ...commonOptions,
                scales: {
                    ...commonOptions.scales,
                    x: {
                        ...commonOptions.scales.x,
                        title: {
                            display: true,
                            text: '频率 (Hz)',
                            color: '#94a3b8'
                        }
                    },
                    y: {
                        ...commonOptions.scales.y,
                        title: {
                            display: true,
                            text: '幅值',
                            color: '#94a3b8'
                        }
                    }
                }
            }
        });

        const attentionCtx = document.getElementById('attentionChart').getContext('2d');
        this.attentionChart = new Chart(attentionCtx, {
            type: 'line',
            data: {
                labels: [],
                datasets: [{
                    label: '注意力指数',
                    data: [],
                    borderColor: '#667eea',
                    backgroundColor: 'rgba(102, 126, 234, 0.1)',
                    borderWidth: 2,
                    fill: true,
                    tension: 0.4,
                    pointRadius: 0,
                    pointHoverRadius: 4,
                    pointBackgroundColor: '#667eea'
                }]
            },
            options: {
                ...commonOptions,
                scales: {
                    ...commonOptions.scales,
                    y: {
                        ...commonOptions.scales.y,
                        min: 0,
                        max: 100,
                        title: {
                            display: true,
                            text: '注意力指数',
                            color: '#94a3b8'
                        }
                    }
                }
            }
        });

        const signalCtx = document.getElementById('signalChart').getContext('2d');
        this.signalChart = new Chart(signalCtx, {
            type: 'line',
            data: {
                labels: [],
                datasets: [{
                    label: '原始信号',
                    data: [],
                    borderColor: '#10b981',
                    borderWidth: 1.5,
                    fill: false,
                    tension: 0.1,
                    pointRadius: 0
                }, {
                    label: '滤波后信号',
                    data: [],
                    borderColor: '#667eea',
                    borderWidth: 1.5,
                    fill: false,
                    tension: 0.1,
                    pointRadius: 0
                }]
            },
            options: {
                ...commonOptions,
                plugins: { legend: { display: true, labels: { color: '#94a3b8' } } },
                scales: {
                    ...commonOptions.scales,
                    y: {
                        ...commonOptions.scales.y,
                        title: {
                            display: true,
                            text: '幅值 (μV)',
                            color: '#94a3b8'
                        }
                    }
                }
            }
        });
    }

    initAnnotationUI() {
        const annotationBtn = document.getElementById('annotationModeBtn');
        const trainBtn = document.getElementById('trainBtn');
        const chartWrapper = document.getElementById('attentionChartWrapper');
        const selectionOverlay = document.getElementById('selectionOverlay');

        annotationBtn.addEventListener('click', () => this.toggleAnnotationMode());
        trainBtn.addEventListener('click', () => this.openTrainModal());

        chartWrapper.addEventListener('mousedown', (e) => this.startSelection(e));
        chartWrapper.addEventListener('mousemove', (e) => this.updateSelection(e));
        chartWrapper.addEventListener('mouseup', (e) => this.endSelection(e));
        chartWrapper.addEventListener('mouseleave', (e) => this.cancelSelection(e));

        document.getElementById('modalClose').addEventListener('click', () => this.closeAnnotationModal());
        document.getElementById('cancelAnnotation').addEventListener('click', () => this.closeAnnotationModal());
        document.getElementById('saveAnnotation').addEventListener('click', () => this.saveAnnotation());

        document.querySelectorAll('.label-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('.label-btn').forEach(b => b.classList.remove('selected'));
                btn.classList.add('selected');
                this.selectedLabel = btn.dataset.label;
                document.getElementById('saveAnnotation').disabled = false;
            });
        });

        document.getElementById('trainModalClose').addEventListener('click', () => this.closeTrainModal());
        document.getElementById('cancelTraining').addEventListener('click', () => this.closeTrainModal());
        document.getElementById('startTraining').addEventListener('click', () => this.startTraining());
    }

    toggleAnnotationMode() {
        this.annotationMode = !this.annotationMode;
        const btn = document.getElementById('annotationModeBtn');
        const hint = document.getElementById('annotationHint');
        const overlay = document.getElementById('selectionOverlay');
        const wrapper = document.getElementById('attentionChartWrapper');

        if (this.annotationMode) {
            btn.classList.add('active');
            btn.innerHTML = '<span>🏷️</span> 退出标注';
            hint.classList.remove('hidden');
            overlay.classList.add('active');
            wrapper.classList.add('annotation-enabled');
        } else {
            btn.classList.remove('active');
            btn.innerHTML = '<span>🏷️</span> 标注模式';
            hint.classList.add('hidden');
            overlay.classList.remove('active');
            wrapper.classList.remove('annotation-enabled');
            this.clearSelection();
        }
    }

    startSelection(e) {
        if (!this.annotationMode) return;
        this.isSelecting = true;
        this.selectionStart = this.getXPosition(e);
        this.selectionEnd = this.selectionStart;
        this.updateSelectionRect();
    }

    updateSelection(e) {
        if (!this.isSelecting) return;
        this.selectionEnd = this.getXPosition(e);
        this.updateSelectionRect();
    }

    endSelection(e) {
        if (!this.isSelecting) return;
        this.isSelecting = false;
        
        const start = Math.min(this.selectionStart, this.selectionEnd);
        const end = Math.max(this.selectionStart, this.selectionEnd);
        
        if (end - start < 5) {
            this.clearSelection();
            return;
        }

        this.openAnnotationModal(start, end);
    }

    cancelSelection(e) {
        if (this.isSelecting) {
            this.isSelecting = false;
            this.clearSelection();
        }
    }

    getXPosition(e) {
        const wrapper = document.getElementById('attentionChartWrapper');
        const rect = wrapper.getBoundingClientRect();
        return ((e.clientX - rect.left) / rect.width) * 100;
    }

    updateSelectionRect() {
        const overlay = document.getElementById('selectionOverlay');
        let existingRect = overlay.querySelector('.selection-rect');
        
        if (!existingRect) {
            existingRect = document.createElement('div');
            existingRect.className = 'selection-rect';
            overlay.appendChild(existingRect);
        }

        const start = Math.min(this.selectionStart, this.selectionEnd);
        const width = Math.abs(this.selectionEnd - this.selectionStart);
        
        existingRect.style.left = `${start}%`;
        existingRect.style.width = `${width}%`;
    }

    clearSelection() {
        this.selectionStart = null;
        this.selectionEnd = null;
        this.selectedLabel = null;
        
        const overlay = document.getElementById('selectionOverlay');
        const rect = overlay.querySelector('.selection-rect');
        if (rect) rect.remove();

        document.querySelectorAll('.label-btn').forEach(b => b.classList.remove('selected'));
        document.getElementById('saveAnnotation').disabled = true;
        document.getElementById('annotationNote').value = '';
    }

    openAnnotationModal(startPercent, endPercent) {
        const startIdx = Math.floor((startPercent / 100) * this.timestampHistory.length);
        const endIdx = Math.ceil((endPercent / 100) * this.timestampHistory.length) - 1;

        if (startIdx < 0 || endIdx >= this.timestampHistory.length || startIdx >= endIdx) {
            this.showToast('请选择有效的数据范围', 'error');
            this.clearSelection();
            return;
        }

        const startTime = this.timestampHistory[startIdx];
        const endTime = this.timestampHistory[endIdx];
        const sampleCount = endIdx - startIdx + 1;
        
        let sumAttention = 0;
        for (let i = startIdx; i <= endIdx; i++) {
            sumAttention += this.attentionHistory[i];
        }
        const avgAttention = sumAttention / sampleCount;

        document.getElementById('selectionTimeRange').textContent = 
            `${new Date(startTime).toLocaleTimeString('zh-CN')} - ${new Date(endTime).toLocaleTimeString('zh-CN')}`;
        document.getElementById('selectionSampleCount').textContent = `${sampleCount} 个数据点`;
        document.getElementById('selectionAvgAttention').textContent = avgAttention.toFixed(1);

        this.pendingAnnotation = { startTime, endTime, avgAttention, sampleCount };
        
        document.getElementById('annotationModal').classList.remove('hidden');
    }

    closeAnnotationModal() {
        document.getElementById('annotationModal').classList.add('hidden');
        this.clearSelection();
    }

    async saveAnnotation() {
        if (!this.selectedLabel || !this.pendingAnnotation) return;

        const note = document.getElementById('annotationNote').value.trim();

        try {
            const response = await fetch('/api/annotations', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    startTime: this.pendingAnnotation.startTime,
                    endTime: this.pendingAnnotation.endTime,
                    label: this.selectedLabel,
                    note: note || null
                })
            });

            const result = await response.json();

            if (result.success) {
                this.showToast('标注保存成功！模型正在训练...');
                this.closeAnnotationModal();
                this.loadAnnotations();
            } else {
                this.showToast(result.error || '保存失败', 'error');
            }
        } catch (err) {
            console.error('Save annotation error:', err);
            this.showToast('网络错误，请重试', 'error');
        }
    }

    async loadAnnotations() {
        try {
            const response = await fetch('/api/annotations');
            this.annotations = await response.json();
            this.renderAnnotations();
            this.updateAnnotationStats();
            this.updateAnnotationOverlays();
        } catch (err) {
            console.error('Load annotations error:', err);
        }
    }

    renderAnnotations() {
        const list = document.getElementById('annotationList');
        
        if (this.annotations.length === 0) {
            list.innerHTML = '<div class="empty-state">暂无标注数据</div>';
            return;
        }

        list.innerHTML = this.annotations.map(ann => `
            <div class="annotation-item ${ann.label}">
                <div style="flex: 1;">
                    <div class="annotation-item-header">
                        <span class="annotation-label ${ann.label}">
                            ${ann.label === 'focus' ? '🎯 专注' : '💭 分心'}
                        </span>
                        <span class="annotation-time">
                            ${new Date(ann.startTime).toLocaleString('zh-CN')} - ${new Date(ann.endTime).toLocaleTimeString('zh-CN')}
                        </span>
                    </div>
                    <div class="annotation-meta">
                        <span>数据点: ${ann.sampleCount}</span>
                        <span>平均注意力: ${ann.avgAttention ? ann.avgAttention.toFixed(1) : '--'}</span>
                        ${ann.modelVersion ? `<span>模型: ${ann.modelVersion}</span>` : ''}
                    </div>
                    ${ann.note ? `<div class="annotation-note">📝 ${ann.note}</div>` : ''}
                </div>
                <button class="delete-btn" onclick="eegMonitor.deleteAnnotation(${ann.id})">删除</button>
            </div>
        `).join('');
    }

    updateAnnotationStats() {
        const focusCount = this.annotations.filter(a => a.label === 'focus').length;
        const distractedCount = this.annotations.filter(a => a.label === 'distracted').length;
        
        document.querySelector('.focus-badge').textContent = `专注: ${focusCount}`;
        document.querySelector('.distracted-badge').textContent = `分心: ${distractedCount}`;
    }

    updateAnnotationOverlays() {
        const wrapper = document.getElementById('attentionChartWrapper');
        
        wrapper.querySelectorAll('.annotation-overlay').forEach(el => el.remove());

        if (this.timestampHistory.length === 0) return;

        const earliestTime = this.timestampHistory[0];
        const latestTime = this.timestampHistory[this.timestampHistory.length - 1];
        const timeRange = latestTime - earliestTime;

        if (timeRange <= 0) return;

        this.annotations.forEach(ann => {
            if (ann.endTime < earliestTime || ann.startTime > latestTime) return;

            const left = Math.max(0, ((ann.startTime - earliestTime) / timeRange) * 100);
            const right = Math.min(100, ((ann.endTime - earliestTime) / timeRange) * 100);
            const width = right - left;

            if (width <= 0) return;

            const overlay = document.createElement('div');
            overlay.className = `annotation-overlay ${ann.label}`;
            overlay.style.left = `${left}%`;
            overlay.style.width = `${width}%`;
            overlay.title = `${ann.label === 'focus' ? '专注' : '分心'}: ${new Date(ann.startTime).toLocaleTimeString('zh-CN')} - ${new Date(ann.endTime).toLocaleTimeString('zh-CN')}`;
            
            wrapper.appendChild(overlay);
        });
    }

    async deleteAnnotation(id) {
        if (!confirm('确定要删除这个标注吗？')) return;

        try {
            const response = await fetch(`/api/annotations/${id}`, { method: 'DELETE' });
            const result = await response.json();
            
            if (result.success) {
                this.showToast('标注已删除');
                this.loadAnnotations();
            } else {
                this.showToast(result.error || '删除失败', 'error');
            }
        } catch (err) {
            console.error('Delete annotation error:', err);
            this.showToast('网络错误，请重试', 'error');
        }
    }

    async openTrainModal() {
        try {
            const response = await fetch('/api/model');
            const data = await response.json();
            
            document.getElementById('modelVersion').textContent = data.current.version;
            document.getElementById('modelSampleCount').textContent = data.current.trainingSamples || '0';
            document.getElementById('modelAccuracy').textContent = 
                data.latestTraining && data.latestTraining.accuracy 
                    ? `${(data.latestTraining.accuracy * 100).toFixed(1)}%` 
                    : '--';

            document.getElementById('trainModal').classList.remove('hidden');
        } catch (err) {
            console.error('Load model info error:', err);
            this.showToast('加载模型信息失败', 'error');
        }
    }

    closeTrainModal() {
        document.getElementById('trainModal').classList.add('hidden');
    }

    async startTraining() {
        const btn = document.getElementById('startTraining');
        btn.disabled = true;
        btn.textContent = '训练中...';

        try {
            const response = await fetch('/api/train', { method: 'POST' });
            const result = await response.json();
            
            if (result.success) {
                this.showToast(`训练完成！版本: ${result.version}, 准确率: ${(result.accuracy * 100).toFixed(1)}%`);
                this.closeTrainModal();
                this.loadAnnotations();
            } else {
                this.showToast(result.error || '训练失败', 'error');
            }
        } catch (err) {
            console.error('Training error:', err);
            this.showToast('网络错误，请重试', 'error');
        } finally {
            btn.disabled = false;
            btn.textContent = '开始训练';
        }
    }

    showToast(message, type = 'success') {
        const toast = document.getElementById('toast');
        const msg = document.getElementById('toastMessage');
        
        msg.textContent = message;
        toast.className = `toast ${type === 'error' ? 'error' : ''}`;
        
        setTimeout(() => {
            toast.classList.add('hidden');
        }, 3000);
    }

    connectWebSocket() {
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${protocol}//${window.location.host}`;

        this.ws = new WebSocket(wsUrl);

        this.ws.onopen = () => {
            this.updateConnectionStatus(true);
            console.log('WebSocket connected');
        };

        this.ws.onmessage = (event) => {
            const data = JSON.parse(event.data);
            this.handleData(data);
        };

        this.ws.onclose = () => {
            this.updateConnectionStatus(false);
            console.log('WebSocket disconnected, reconnecting...');
            setTimeout(() => this.connectWebSocket(), 3000);
        };

        this.ws.onerror = (error) => {
            console.error('WebSocket error:', error);
        };
    }

    updateConnectionStatus(connected) {
        const dot = document.getElementById('statusDot');
        const text = document.getElementById('statusText');

        if (connected) {
            dot.className = 'status-dot connected';
            text.textContent = '已连接';
        } else {
            dot.className = 'status-dot disconnected';
            text.textContent = '已断开';
        }
    }

    handleData(data) {
        if (data.type === 'eeg_data') {
            this.updateAttention(data.attentionIndex, data.timestamp);
            this.updateSpectrum(data.spectrum);
            this.updateSignal(data.rawSignal, data.filteredSignal);
            this.updateBandPowers(data.bandPowers);
        }
    }

    updateAttention(attention, timestamp) {
        document.getElementById('attentionValue').textContent = attention.toFixed(1);
        document.getElementById('attentionScaleFill').style.width = `${attention}%`;

        const trend = document.getElementById('attentionTrend');
        if (attention > this.lastAttention) {
            trend.textContent = '↑ 上升';
            trend.style.color = '#10b981';
        } else if (attention < this.lastAttention) {
            trend.textContent = '↓ 下降';
            trend.style.color = '#ef4444';
        } else {
            trend.textContent = '→ 稳定';
            trend.style.color = '#64748b';
        }
        this.lastAttention = attention;

        this.attentionHistory.push(attention);
        this.timestampHistory.push(timestamp);
        
        if (this.attentionHistory.length > this.maxDataPoints) {
            this.attentionHistory.shift();
            this.timestampHistory.shift();
        }

        this.attentionChart.data.labels = Array(this.attentionHistory.length).fill('');
        this.attentionChart.data.datasets[0].data = [...this.attentionHistory];
        this.attentionChart.update('none');

        this.updateAnnotationOverlays();
    }

    updateSpectrum(spectrum) {
        const { frequencies, magnitudes } = spectrum;
        const displayLength = Math.min(50, frequencies.length);

        this.spectrumChart.data.labels = frequencies.slice(0, displayLength).map(f => f.toFixed(1));
        this.spectrumChart.data.datasets[0].data = magnitudes.slice(0, displayLength);
        this.spectrumChart.update('none');
    }

    updateSignal(rawSignal, filteredSignal) {
        this.signalHistory.push({ raw: rawSignal, filtered: filteredSignal });
        if (this.signalHistory.length > this.maxSignalPoints) {
            this.signalHistory.shift();
        }

        this.signalChart.data.labels = Array(this.signalHistory.length).fill('');
        this.signalChart.data.datasets[0].data = this.signalHistory.map(s => s.raw);
        this.signalChart.data.datasets[1].data = this.signalHistory.map(s => s.filtered);
        this.signalChart.update('none');
    }

    updateBandPowers(bandPowers) {
        const formatPower = (power) => (power * 1000).toFixed(2);
        
        document.getElementById('deltaValue').textContent = formatPower(bandPowers.delta);
        document.getElementById('thetaValue').textContent = formatPower(bandPowers.theta);
        document.getElementById('alphaValue').textContent = formatPower(bandPowers.alpha);
        document.getElementById('betaValue').textContent = formatPower(bandPowers.beta);
        document.getElementById('gammaValue').textContent = formatPower(bandPowers.gamma);
    }
}

let eegMonitor;
document.addEventListener('DOMContentLoaded', () => {
    eegMonitor = new EEGMonitor();
});
