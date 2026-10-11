import React from 'react';
import { ManagedUsersPage } from './ManagedUsersPage.jsx';

export function AdminsPage() {
    return <ManagedUsersPage role="Admin" />;
}

export function UsersPage() {
    return <ManagedUsersPage role="Agent" />;
}
