import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { UserService, User } from '../../../shared/services/user.service';

@Component({
  selector: 'app-view-user',
  standalone: true,
  imports: [CommonModule, RouterModule],
  templateUrl: './view-user.component.html',
  styleUrls: ['./view-user.component.scss']
})
export class ViewUserComponent implements OnInit {
  user: User | null = null;
  isLoading = false;
  userId: string = '';

  constructor(
    private readonly route: ActivatedRoute,
    private readonly router: Router,
    private readonly userService: UserService
  ) {}

  ngOnInit(): void {
    this.route.params.subscribe(params => {
      this.userId = params['id'];
      if (this.userId) {
        this.loadUser();
      }
    });
  }

  loadUser(): void {
    this.isLoading = true;
    this.userService.getUserById(this.userId).subscribe({
      next: (user) => {
        this.user = user || null;
        this.isLoading = false;
      },
      error: (error) => {
        console.error('Error loading user:', error);
        this.isLoading = false;
      }
    });
  }

  onEdit(): void {
    if (this.user) {
      this.router.navigate(['/users/edit', this.user.id]);
    }
  }

  onBack(): void {
    this.router.navigate(['/users/list']);
  }

  onDelete(): void {
    if (this.user && confirm(`Are you sure you want to delete ${this.user.firstName} ${this.user.lastName}?`)) {
      this.userService.deleteUser(this.user.id).subscribe({
        next: (success) => {
          if (success) {
            this.router.navigate(['/users/list']);
          }
        },
        error: (error) => {
          console.error('Error deleting user:', error);
        }
      });
    }
  }

  getStatusClass(status: string): string {
    switch (status) {
      case 'Accepted':
        return 'status-accepted';
      case 'Invitation Sent':
        return 'status-invitation-sent';
      case 'Declined':
        return 'status-declined';
      default:
        return 'status-default';
    }
  }
}
