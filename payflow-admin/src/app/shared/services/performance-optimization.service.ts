import { Injectable } from '@angular/core';

@Injectable({
  providedIn: 'root'
})
export class PerformanceOptimizationService {
  
  constructor() {
    this.initializePerformanceOptimizations();
  }

  private initializePerformanceOptimizations(): void {
    // Preload critical resources
    this.preloadCriticalResources();
    
    // Initialize performance monitoring
    this.initializePerformanceMonitoring();
    
    // Optimize images
    this.optimizeImages();
  }

  private preloadCriticalResources(): void {
    // Preload critical CSS
    const link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'style';
    link.href = '/assets/styles/vms-styles.scss';
    document.head.appendChild(link);

    // Preload critical fonts
    const fontLink = document.createElement('link');
    fontLink.rel = 'preload';
    fontLink.as = 'font';
    fontLink.type = 'font/woff2';
    fontLink.crossOrigin = '';
    document.head.appendChild(fontLink);
  }

  private initializePerformanceMonitoring(): void {
    // Performance Observer for monitoring
    if ('PerformanceObserver' in window) {
      const observer = new PerformanceObserver((list) => {
        list.getEntries().forEach((entry) => {
          if (entry.entryType === 'largest-contentful-paint') { // NOSONAR
            
          }
          if (entry.entryType === 'first-input') { // NOSONAR
            const eventEntry = entry as PerformanceEventTiming; // NOSONAR
          }
        });
      });

      observer.observe({ entryTypes: ['largest-contentful-paint', 'first-input'] });
    }
  }

  private optimizeImages(): void {
    // Add intersection observer for lazy loading images
    if ('IntersectionObserver' in window) {
      const imageObserver = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            const img = entry.target as HTMLImageElement;
            img.src = img.dataset['src'] || ''; // NOSONAR
            img.classList.remove('lazy');
            imageObserver.unobserve(img);
          }
        });
      });

      // Observe all lazy images
      document.querySelectorAll('img[data-src]').forEach((img) => {
        imageObserver.observe(img);
      });
    }
  }

  // Method to manually trigger performance optimizations
  public optimizeComponent(): void {
    // Force garbage collection if available (non-standard, Chrome --js-flags=--expose-gc only)
    const windowWithGc = window as Window & { gc?: () => void };
    if (windowWithGc.gc) {
      windowWithGc.gc();
    }

    // Optimize animations
    this.optimizeAnimations();
  }

  private optimizeAnimations(): void {
    // Reduce animations for users who prefer reduced motion
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      document.documentElement.style.setProperty('--animation-duration', '0.01ms');
    }
  }

  // Web Vitals tracking
  public trackWebVitals(): void {
    // Track Cumulative Layout Shift (CLS)
    let clsValue = 0;
    let clsEntries: PerformanceEntry[] = []; // NOSONAR

    if ('PerformanceObserver' in window) {
      const clsObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const layoutShiftEntry = entry as any; // Type assertion for layout shift
          if (!layoutShiftEntry.hadRecentInput) {
            clsValue += layoutShiftEntry.value;
            clsEntries.push(entry);
          }
        }
      
      });

      clsObserver.observe({ entryTypes: ['layout-shift'] });
    }
  }
}
