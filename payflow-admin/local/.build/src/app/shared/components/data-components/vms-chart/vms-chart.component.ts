import { Component, OnInit, OnDestroy, ViewChild, ElementRef, AfterViewInit, input, output, ChangeDetectionStrategy } from '@angular/core';


export interface ChartData {
  labels?: string[];
  datasets?: ChartDataset[];
}

export interface ChartDataset {
  label?: string;
  data: (number | null)[];
  backgroundColor?: string | string[];
  borderColor?: string | string[];
  borderWidth?: number;
  fill?: boolean;
  tension?: number;
}

export interface ChartOptions {
  responsive?: boolean;
  maintainAspectRatio?: boolean;
  plugins?: {
    legend?: {
      display?: boolean;
      position?: 'top' | 'bottom' | 'left' | 'right';
    };
    tooltip?: {
      enabled?: boolean;
    };
  };
  scales?: {
    x?: {
      display?: boolean;
      grid?: {
        display?: boolean;
      };
    };
    y?: {
      display?: boolean;
      grid?: {
        display?: boolean;
      };
      beginAtZero?: boolean;
    };
  };
  animation?: {
    duration?: number;
  };
}

interface LegendItem {
  label: string;
  color: string;
  hidden: boolean;
  datasetIndex: number;
}

type ChartType = 'line' | 'bar' | 'pie' | 'doughnut' | 'area';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-chart',
  standalone: true,
  imports: [],
  template: `
    <div class="vms-chart-container" [style.height]="height()">
      <div #chartCanvas class="chart-canvas" [class.responsive]="responsive()">
        <canvas #canvas [width]="canvasWidth" [height]="canvasHeight"></canvas>
    
        <!-- Loading State -->
        @if (isLoading) {
          <div class="chart-loading">
            <div class="loading-spinner"></div>
            <span>Loading chart...</span>
          </div>
        }
    
        <!-- Error State -->
        @if (hasError) {
          <div class="chart-error">
            <div class="error-icon">⚠️</div>
            <span>Failed to load chart</span>
            <button class="retry-btn" (click)="retry()">Retry</button>
          </div>
        }
    
        <!-- No Data State -->
        @if (!hasData && !isLoading && !hasError) {
          <div class="chart-no-data">
            <div class="no-data-icon">📊</div>
            <span>No data available</span>
          </div>
        }
      </div>
    
      <!-- Chart Legend (if custom) -->
      @if (showCustomLegend()) {
        <div class="chart-legend">
          @for (item of legendItems; track trackByLegendItem($index, item)) {
            <div
              class="legend-item"
              [class.hidden]="item.hidden"
              (click)="toggleLegendItem(item)">
              <span class="legend-color" [style.background-color]="item.color"></span>
              <span class="legend-label">{{ item.label }}</span>
            </div>
          }
        </div>
      }
    </div>
    `,
  styleUrls: ['./vms-chart.component.scss']
})
export class VmsChartComponent implements OnInit, AfterViewInit, OnDestroy {
  @ViewChild('canvas', { static: true }) canvasRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('chartCanvas', { static: true }) chartContainer!: ElementRef<HTMLDivElement>;

  readonly type = input<ChartType>('line');
  readonly data = input<ChartData>({});
  readonly options = input<ChartOptions>({});
  readonly height = input<string>('400px');
  readonly responsive = input<boolean>(true);
  readonly showCustomLegend = input<boolean>(false);

  readonly chartClick = output<any>();
  readonly legendClick = output<any>();

  // Component state
  isLoading: boolean = false;
  hasError: boolean = false;
  // Chart context
  private  ctx!: CanvasRenderingContext2D;
  private readonly animationId?: number;
  private resizeObserver?: ResizeObserver;

  // Properties for legend items
  legendItems: LegendItem[] = [];
  hasData: boolean = false;
  canvasWidth: number = 0;
  canvasHeight: number = 0;

  public ngOnInit(): void {
    this.validateData();
    this.initializeLegend();
  }

  public ngAfterViewInit(): void {
    this.initializeChart();
    this.setupResizeObserver();
  }

  public ngOnDestroy(): void {
    this.cleanup();
  }

  private validateData(): void {
    const data = this.data();
    this.hasData = !!(data.labels?.length || data.datasets?.length); // NOSONAR
    this.hasError = false;
  }

  private initializeChart(): void {
    if (!this.canvasRef?.nativeElement) {
      this.hasError = true;
      return;
    }

    this.ctx = this.canvasRef.nativeElement.getContext('2d')!;
    if (!this.ctx) {
      this.hasError = true;
      return;
    }

    this.updateCanvasSize();
    this.renderChart();
  }

  private updateCanvasSize(): void {
    if (!this.chartContainer?.nativeElement) return;

    const container = this.chartContainer.nativeElement;
    const rect = container.getBoundingClientRect();
    
    this.canvasWidth = rect.width || 800;
    this.canvasHeight = rect.height || 400;

    const canvas = this.canvasRef.nativeElement;
    const dpr = window.devicePixelRatio || 1;
    
    canvas.width = this.canvasWidth * dpr;
    canvas.height = this.canvasHeight * dpr;
    canvas.style.width = this.canvasWidth + 'px';
    canvas.style.height = this.canvasHeight + 'px';
    
    this.ctx.scale(dpr, dpr);
  }

  private renderChart(): void {
    if (!this.ctx || !this.hasData) return;

    this.isLoading = true;
    
    // Clear canvas
    this.ctx.clearRect(0, 0, this.canvasWidth, this.canvasHeight);

    try {
      switch (this.type()) {
        case 'line':
        case 'area':
          this.renderLineChart();
          break;
        case 'bar':
          this.renderBarChart();
          break;
        case 'pie':
        case 'doughnut':
          this.renderPieChart();
          break;
        default:
          this.renderLineChart();
      }
      this.hasError = false;
    } catch (error) {
      console.error('Chart rendering error:', error);
      this.hasError = true;
    } finally {
      this.isLoading = false;
    }
  }

  private renderLineChart(): void {
    const data = this.data();
    if (!data.datasets?.length || !data.labels?.length) return;

    const padding = 60;
    const chartWidth = this.canvasWidth - (padding * 2);
    const chartHeight = this.canvasHeight - (padding * 2);

    // Calculate scales
    const xStep = chartWidth / (data.labels.length - 1);
    const maxValue = Math.max(...data.datasets.flatMap(ds => ds.data.filter(d => d !== null)));
    const minValue = Math.min(...data.datasets.flatMap(ds => ds.data.filter(d => d !== null)));
    const yRange = maxValue - minValue || 1;

    // Draw grid
    this.drawGrid(padding, chartWidth, chartHeight, data.labels.length, 5);

    // Draw axes
    this.drawAxes(padding, chartWidth, chartHeight);

    // Draw labels
    this.drawLabels(padding, chartWidth, chartHeight, data.labels, [minValue, maxValue]);

    // Draw datasets
    data.datasets.forEach((dataset, index) => {
      const color = dataset.borderColor || this.getDefaultColor(index);
      const fillColor = this.type() === 'area' ? this.hexToRgba(color as string, 0.2) : 'transparent';

      this.drawLine(dataset.data, padding, xStep, chartHeight, minValue, yRange, color as string, fillColor, dataset.tension || 0.4); // NOSONAR
    });
  }

  private renderBarChart(): void {
    const data = this.data();
    if (!data.datasets?.length || !data.labels?.length) return;

    const padding = 60;
    const chartWidth = this.canvasWidth - (padding * 2);
    const chartHeight = this.canvasHeight - (padding * 2);

    const barWidth = chartWidth / data.labels.length * 0.8;
    const barSpacing = chartWidth / data.labels.length * 0.2;
    const groupWidth = barWidth / data.datasets.length;

    const maxValue = Math.max(...data.datasets.flatMap(ds => ds.data.filter(d => d !== null)));
    const minValue = 0; // Bars typically start from 0

    // Draw grid and axes
    this.drawGrid(padding, chartWidth, chartHeight, data.labels.length, 5);
    this.drawAxes(padding, chartWidth, chartHeight);
    this.drawLabels(padding, chartWidth, chartHeight, data.labels, [minValue, maxValue]);

    // Draw bars
    data.datasets.forEach((dataset, datasetIndex) => {
      const color = dataset.backgroundColor || this.getDefaultColor(datasetIndex);

      dataset.data.forEach((value, labelIndex) => {
        if (value === null) return;

        const x = padding + (labelIndex * (barWidth + barSpacing)) + (datasetIndex * groupWidth);
        const barHeight = (value / maxValue) * chartHeight;
        const y = padding + chartHeight - barHeight;

        this.ctx.fillStyle = color as string;
        this.ctx.fillRect(x, y, groupWidth * 0.9, barHeight);
      });
    });
  }

  private renderPieChart(): void {
    const data = this.data();
    if (!data.datasets?.length) return;

    const centerX = this.canvasWidth / 2;
    const centerY = this.canvasHeight / 2;
    const radius = Math.min(centerX, centerY) - 40;
    const innerRadius = this.type() === 'doughnut' ? radius * 0.5 : 0;

    const dataset = data.datasets[0];
    const total = dataset.data.reduce((sum, value) => (sum || 0) + (value || 0), 0) || 1; // NOSONAR
    
    let currentAngle = -Math.PI / 2; // Start from top

    dataset.data.forEach((value, index) => {
      if (value === null || value === 0) return;
      
      const sliceAngle = (value / total) * 2 * Math.PI;
      const color = Array.isArray(dataset.backgroundColor) 
        ? dataset.backgroundColor[index] || this.getDefaultColor(index) // NOSONAR
        : dataset.backgroundColor || this.getDefaultColor(index); // NOSONAR

      // Draw slice
      this.ctx.beginPath();
      this.ctx.moveTo(centerX, centerY);
      this.ctx.arc(centerX, centerY, radius, currentAngle, currentAngle + sliceAngle);
      this.ctx.closePath();
      this.ctx.fillStyle = color as string; //NOSONAR
      this.ctx.fill();

      // Draw inner circle for doughnut
      if (this.type() === 'doughnut') {
        this.ctx.beginPath();
        this.ctx.arc(centerX, centerY, innerRadius, 0, 2 * Math.PI);
        this.ctx.fillStyle = '#ffffff';
        this.ctx.fill();
      }

      currentAngle += sliceAngle;
    });
  }

  private drawGrid(padding: number, width: number, height: number, xLines: number, yLines: number): void {
    this.ctx.strokeStyle = '#e2e8f0';
    this.ctx.lineWidth = 1;

    // Vertical lines
    for (let i = 0; i <= xLines; i++) {
      const x = padding + (i * width / (xLines - 1));
      this.ctx.beginPath();
      this.ctx.moveTo(x, padding);
      this.ctx.lineTo(x, padding + height);
      this.ctx.stroke();
    }

    // Horizontal lines
    for (let i = 0; i <= yLines; i++) {
      const y = padding + (i * height / yLines);
      this.ctx.beginPath();
      this.ctx.moveTo(padding, y);
      this.ctx.lineTo(padding + width, y);
      this.ctx.stroke();
    }
  }

  private drawAxes(padding: number, width: number, height: number): void {
    this.ctx.strokeStyle = '#4a5568';
    this.ctx.lineWidth = 2;

    // X axis
    this.ctx.beginPath();
    this.ctx.moveTo(padding, padding + height);
    this.ctx.lineTo(padding + width, padding + height);
    this.ctx.stroke();

    // Y axis
    this.ctx.beginPath();
    this.ctx.moveTo(padding, padding);
    this.ctx.lineTo(padding, padding + height);
    this.ctx.stroke();
  }

  private drawLabels(padding: number, width: number, height: number, labels: string[], yRange: [number, number]): void {
    this.ctx.fillStyle = '#4a5568';
    this.ctx.font = '12px Inter, sans-serif';
    this.ctx.textAlign = 'center';

    // X labels
    labels.forEach((label, index) => {
      const x = padding + (index * width / (labels.length - 1));
      this.ctx.fillText(label, x, padding + height + 20);
    });

    // Y labels
    this.ctx.textAlign = 'right';
    const [minValue, maxValue] = yRange;
    for (let i = 0; i <= 5; i++) {
      const value = minValue + (maxValue - minValue) * (1 - i / 5);
      const y = padding + (i * height / 5);
      this.ctx.fillText(value.toFixed(0), padding - 10, y + 4);
    }
  }

  private drawLine(data: (number | null)[], padding: number, xStep: number, chartHeight: number, minValue: number, yRange: number, color: string, fillColor: string, tension: number): void { //NOSONAR
    const points = data.map((value, index) => {
      if (value === null) return null;
      return {
        x: padding + (index * xStep),
        y: padding + chartHeight - ((value - minValue) / yRange * chartHeight)
      };
    }).filter(p => p !== null);

    if (points.length === 0) return;

    // Fill area if needed
    if (fillColor !== 'transparent') {
      this.ctx.beginPath();
      this.ctx.moveTo(points[0]!.x, padding + chartHeight); //NOSONAR
      points.forEach((point, index) => {
        if (index === 0) {
          this.ctx.lineTo(point!.x, point!.y); //NOSONAR
        } else {
          this.drawBezierCurve(points[index - 1]!, point!, tension); //NOSONAR
        }
      });
      this.ctx.lineTo(points[points.length - 1]!.x, padding + chartHeight); //NOSONAR
      this.ctx.fillStyle = fillColor;
      this.ctx.fill();
    }

    // Draw line
    this.ctx.beginPath();
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = 2;
    this.ctx.moveTo(points[0]!.x, points[0]!.y); //NOSONAR
    
    points.forEach((point, index) => {
      if (index > 0) {
        this.drawBezierCurve(points[index - 1]!, point!, tension); //NOSONAR
      }
    });
    
    this.ctx.stroke();

    // Draw points
    points.forEach(point => {
      this.ctx.beginPath();
      this.ctx.arc(point!.x, point!.y, 4, 0, 2 * Math.PI); //NOSONAR
      this.ctx.fillStyle = color;
      this.ctx.fill();
      this.ctx.strokeStyle = '#ffffff';
      this.ctx.lineWidth = 2;
      this.ctx.stroke();
    });
  }

  private drawBezierCurve(p1: { x: number, y: number }, p2: { x: number, y: number }, tension: number): void {
    const cp1x = p1.x + (p2.x - p1.x) * tension;
    const cp1y = p1.y;
    const cp2x = p2.x - (p2.x - p1.x) * tension;
    const cp2y = p2.y;
    
    this.ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y);
  }

  private initializeLegend(): void {
    const data = this.data();
    if (!data.datasets) return;

    this.legendItems = data.datasets.map((dataset, index) => ({
      label: dataset.label || `Dataset ${index + 1}`, // NOSONAR
      color: (dataset.backgroundColor || dataset.borderColor || this.getDefaultColor(index)) as string, // NOSONAR
      hidden: false,
      datasetIndex: index
    }));
  }

  private setupResizeObserver(): void {
    if (!this.responsive() || !this.chartContainer?.nativeElement) return;

    this.resizeObserver = new ResizeObserver(() => {
      this.updateCanvasSize();
      this.renderChart();
    });

    this.resizeObserver.observe(this.chartContainer.nativeElement);
  }

  private cleanup(): void {
    if (this.animationId) {
      cancelAnimationFrame(this.animationId);
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
    }
  }

  private getDefaultColor(index: number): string {
    const colors = [
      '#1A5FBE', '#48bb78', '#ed8936', '#667eea', '#406896',
      '#38b2ac', '#43c8ae', '#385b82', '#26a69a', '#ffa726'
    ];
    return colors[index % colors.length];
  }

  private hexToRgba(hex: string, alpha: number): string {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  // Public methods
  toggleLegendItem(item: any): void {
    item.hidden = !item.hidden;
    this.legendClick.emit(item);
    this.renderChart();
  }

  retry(): void {
    this.hasError = false;
    this.validateData();
    this.renderChart();
  }

  // Track by functions
  trackByLegendItem(index: number, item: any): number {
    return item.datasetIndex;
  }
}
