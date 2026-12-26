import { Component } from '@angular/core';


@Component({
  selector: 'app-courses',
  standalone: true,
  imports: [],
  template: `
    <div class="courses-container">
      <div class="page-header">
        <h1 class="page-title">Course Management</h1>
        <p class="page-subtitle">Create and manage educational courses</p>
      </div>

      <div class="courses-content">
        <div class="placeholder-card">
          <div class="placeholder-icon">📚</div>
          <h3>Courses Module</h3>
          <p>This is a placeholder for the Course management module. Features to implement:</p>
          <ul>
            <li>Course catalog with categories</li>
            <li>Course creation wizard</li>
            <li>Content management</li>
            <li>Student enrollment</li>
            <li>Progress tracking</li>
            <li>Assessments and quizzes</li>
          </ul>
        </div>
      </div>
    </div>
  `,
  styles: [`
    .courses-container {
      padding: 2rem;
      max-width: 1200px;
      margin: 0 auto;
    }

    .page-header {
      margin-bottom: 2rem;
    }

    .page-title {
      font-size: 2rem;
      font-weight: 700;
      color: #2d3748;
      margin: 0 0 0.5rem 0;
    }

    .page-subtitle {
      color: #718096;
      margin: 0;
      font-size: 1.1rem;
    }

    .placeholder-card {
      background: white;
      padding: 3rem;
      border-radius: 12px;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
      text-align: center;
    }

    .placeholder-icon {
      font-size: 4rem;
      margin-bottom: 1rem;
    }

    .placeholder-card h3 {
      font-size: 1.5rem;
      color: #2d3748;
      margin-bottom: 1rem;
    }

    .placeholder-card p {
      color: #718096;
      margin-bottom: 1.5rem;
    }

    .placeholder-card ul {
      text-align: left;
      color: #718096;
      max-width: 300px;
      margin: 0 auto;
    }

    .placeholder-card li {
      margin-bottom: 0.5rem;
    }
  `]
})
export class CoursesComponent {}
