# Patient Appointment Scheduling & Management System

A secure full-stack appointment management system designed for small clinics. The system provides separate portals for **Patients, Doctors, and Administrators**, with role-based access control, authentication, appointment management, doctor availability management, waitlist handling, and automated appointment-related workflows.

This project was developed as my **Bachelor's thesis in Information Systems & Cyber Security** at Vilnius University.

---

## Project Overview

The Patient Appointment Scheduling & Management System is designed to digitize and simplify appointment management for small clinics.

The system allows patients to:

1. Register and securely authenticate
2. View available doctors
3. View doctor availability and time slots
4. Book appointments
5. Reschedule appointments
6. Cancel appointments
7. Join a waitlist when appointments are unavailable
8. Receive appointment and waitlist-related notifications
9. Manage their profile and appointments

Doctors can:

1.  Register and access their doctor portal
2.  Manage their availability
3.  View upcoming appointments
4.  Manage appointment-related information
5.  Handle requests related to their availability

Administrators can:

1.  Manage doctors
2.  Approve doctor registrations
3.  Manage doctor availability and time slots
4.  Monitor system activity
5.  Manage clinic scheduling operations

---

##  Cybersecurity & Security Features

Security was an important part of the system design and implementation.

### Authentication

1.  Secure user authentication
2.  Two-Factor Authentication (2FA)
3.  Protected access to authenticated resources
4.  Authentication middleware for protected API routes

### Role-Based Access Control

The system implements **Role-Based Access Control (RBAC)** to restrict access based on the user's role.

The main roles are:

*Patient*
*Doctor*
*Administrator*

Users can only access functionality and resources permitted for their role.

### Authorization

* Protected API endpoints
* Role-based authorization middleware
* Separate access permissions for Patient, Doctor, and Admin portals
* Authorization checks before performing sensitive operations

### API & Backend Security

* Authentication and authorization checks on backend routes
* Input validation for API requests
* Controlled database access through the backend
* Separation of frontend, backend, and database layers
* Sensitive configuration handled through environment variables

### Database Security & Integrity

The application uses PostgreSQL for persistent data storage.

Database design includes separate entities for:

* Patients
* Doctors
* Appointments
* Doctor availability
* Time slots
* Waitlist entries
* Doctor activity logs

The appointment system also includes database-level controls to help prevent scheduling conflicts and maintain appointment capacity rules.

---

## ⚙️ Appointment Management & Automation

The system provides an automated workflow for appointment management.

### Appointment Workflow

1. Patient selects a doctor.
2. Available dates are displayed.
3. Available time slots are retrieved.
4. Patient selects an available slot.
5. The appointment is created through the backend.
6. The selected time slot is updated to prevent conflicting bookings.
7. Appointment information is stored in PostgreSQL.
8. Relevant notifications can be sent to the patient.

### Rescheduling

Patients can reschedule appointments based on available doctor time slots.

The backend performs checks on both the existing appointment and the target time slot to help maintain appointment consistency.

### Cancellation

Patients can cancel appointments according to the implemented appointment workflow.

### Waitlist

When a suitable appointment slot is unavailable, patients can join a virtual waitlist.

The system supports:

* Joining the waitlist
* Viewing the patient's waitlist status
* Cancelling a waitlist request
* Automated waitlist offers
* Acceptance of available appointment offers within the defined acceptance period
* Email notifications for waitlist events

---

# User Portals

# Patient Portal

Patients can:

* Register and log in
* Complete and manage their profile
* Browse approved doctors
* View doctor availability
* Book appointments
* Reschedule appointments
* Cancel appointments
* View their appointments
* Join and manage waitlist requests
* Receive relevant notifications

### Doctor Portal

Doctors can:

* Register and authenticate
* Access their dashboard
* View appointments
* Manage available dates
* Manage available time slots
* Request time off
* Manage scheduling-related activities

### Administrator Portal

Administrators can:

* Approve doctor registrations
* Manage doctors
* Manage doctor availability
* Manage time slots
* Monitor doctor activity
* Manage clinic scheduling operations

---

## Technology Stack

### Frontend

* React.js
* Vite
* Axios
* JavaScript
* HTML5
* CSS

### Backend

* Node.js
* Express.js
* REST APIs
* Authentication & Authorization Middleware

### Database

* PostgreSQL

### Security & Development Tools

* JWT-based authentication
* Role-Based Access Control (RBAC)
* Two-Factor Authentication (2FA)
* Password hashing
* Kali Linux
* Wireshark
* VirtualBox
* Splunk

---

##  System Architecture

The system follows a client-server architecture:
                    ┌─────────────────────┐
                    │      Patient        │
                    │       Portal        │
                    └──────────┬──────────┘
                               │
                    ┌──────────▼──────────┐
                    │      React.js       │
                    │     Frontend        │
                    └──────────┬──────────┘
                               │
                         REST API / HTTP
                               │
                    ┌──────────▼──────────┐
                    │   Node.js /         │
                    │   Express Backend   │
                    └──────────┬──────────┘
                               │
              ┌────────────────┼────────────────┐
              │                │                │
       Authentication      Business Logic    RBAC
              │                │                │
              └────────────────┼────────────────┘
                               │
                    ┌──────────▼──────────┐
                    │     PostgreSQL      │
                    │      Database       │
                    └─────────────────────┘
```

Main Database Components

The PostgreSQL database contains data structures for:

* `patients`
* `doctors`
* `appointments`
* `doctor_available_dates`
* `doctor_time_slots`
* `doctor_activity_logs`
* `waitlist`

The database design was created to support appointment scheduling, availability management, waitlist operations, user roles, and system activity tracking.

---

## Backend Structure

The backend is organized into separate components for maintainability and separation of responsibilities.

```text
clinic-backend/
│
├── controllers/
├── middleware/
├── routes/
├── services/
├── utils/
├── tool/
├── config.js
├── database.js
├── hash.js
└── package.json
```

### Controllers

Handle application-specific business operations for patients, doctors, administrators, and appointments.

### Middleware

Handles cross-cutting functionality such as authentication and authorization.

### Routes

Defines the REST API endpoints used by the frontend.

### Services

Contains reusable business logic, including appointment and waitlist-related functionality.

### Utils

Contains supporting functionality such as email and other utility functions.

---

## Security Design

Security considerations were incorporated throughout the application rather than being treated as a separate feature.

The system applies security controls at multiple layers:

```text
User
  │
  ▼
Authentication
  │
  ▼
Two-Factor Authentication
  │
  ▼
Authorization / RBAC
  │
  ▼
Protected API Endpoint
  │
  ▼
Backend Business Logic
  │
  ▼
PostgreSQL Database
```

This layered approach helps ensure that users can only access functionality and information appropriate to their role.

---

## 📊 Key Security Concepts Demonstrated

Through this project, I gained practical experience with:

* Authentication
* Two-Factor Authentication
* Authorization
* Role-Based Access Control
* API security
* Secure backend architecture
* Password hashing
* Database security
* Access control
* Input validation
* Security-focused application design
* Logging and activity monitoring
* Secure handling of application configuration

---

##  Thesis Context

This system was developed as part of my Bachelor's thesis:

**Patient Appointment Scheduling & Management System for Small Clinics**

### Main objectives

* Digitize appointment booking
* Support appointment rescheduling and cancellation
* Manage doctor availability
* Implement waitlist handling
* Provide role-based access
* Improve appointment management for small clinics
* Apply security principles to a real-world web application

---

##  What I Learned

This project provided practical experience in:

* Full-stack application development
* REST API development
* PostgreSQL database design
* Authentication and authorization
* Role-Based Access Control
* Secure application design
* Backend development with Node.js and Express
* Frontend development with React
* Debugging and troubleshooting
* Designing real-world appointment workflows
* Implementing automated scheduling and waitlist processes

---

##  My Role

I designed and developed the system as part of my Bachelor's thesis, including the frontend, backend, database integration, authentication and authorization mechanisms, appointment workflows, role-based access, doctor availability management, and waitlist functionality.

---

## Project Status

The project was developed as a functional thesis application and is maintained as a demonstration of my full-stack development and cybersecurity knowledge.

---

## Contact

**Aishwariya Gopan**

Cyber Security Analyst
Information Systems & Cyber Security Graduate

LinkedIn: linkedin.com/in/aishwariya-gopan
