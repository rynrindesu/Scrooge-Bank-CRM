# Snapshot Mock Data

Fixed fixture data for mocking client-service and transaction-service responses
in snapshot endpoint tests and local development.

---

## Shared UUIDs

| Entity | ID |
|---|---|
| Agent Sarah Chen | `a0000000-0000-4000-8000-000000000001` |
| Alice Ang | `c0000000-0000-4000-8000-000000000001` |
| Bob Boon | `c0000000-0000-4000-8000-000000000002` |
| Alice Account 1 (Savings) | `ac000000-0000-4000-8000-000000000001` |
| Alice Account 2 (Current) | `ac000000-0000-4000-8000-000000000002` |
| Bob Account 1 (Savings) | `ac000000-0000-4000-8000-000000000003` |

---

## GET /api/clients/:clientId — client-service

### Alice Ang (`c0000000-0000-4000-8000-000000000001`)

```json
{
  "clientId": "c0000000-0000-4000-8000-000000000001",
  "fullName": "Alice Ang",
  "dateOfBirth": "1990-05-15",
  "nationality": "Singaporean",
  "nricPassport": "S0000001A",
  "email": "alice.ang@example.com",
  "phone": "+65 9111 2222",
  "address": "123 Orchard Road #05-01, Singapore 238858",
  "assignedAgentId": "a0000000-0000-4000-8000-000000000001",
  "status": "Active",
  "createdAt": "2026-01-10T08:00:00.000Z",
  "updatedAt": "2026-01-10T08:00:00.000Z"
}
```

### Bob Boon (`c0000000-0000-4000-8000-000000000002`)

```json
{
  "clientId": "c0000000-0000-4000-8000-000000000002",
  "fullName": "Bob Boon",
  "dateOfBirth": "1985-08-22",
  "nationality": "Singaporean",
  "nricPassport": "S0000002B",
  "email": "bob.boon@example.com",
  "phone": "+65 9333 4444",
  "address": "45 Marine Parade #10-05, Singapore 449269",
  "assignedAgentId": "a0000000-0000-4000-8000-000000000001",
  "status": "Active",
  "createdAt": "2026-02-14T09:00:00.000Z",
  "updatedAt": "2026-02-14T09:00:00.000Z"
}
```

---

## GET /api/clients/:clientId/accounts — client-service

### Alice's accounts

```json
{
  "items": [
    {
      "accountId": "ac000000-0000-4000-8000-000000000001",
      "clientId": "c0000000-0000-4000-8000-000000000001",
      "accountNumber": "SGD-001-234567",
      "accountType": "Savings",
      "balance": "8750.00",
      "currency": "SGD",
      "status": "Active",
      "createdAt": "2026-01-10T08:00:00.000Z",
      "updatedAt": "2026-09-20T00:00:00.000Z"
    },
    {
      "accountId": "ac000000-0000-4000-8000-000000000002",
      "clientId": "c0000000-0000-4000-8000-000000000001",
      "accountNumber": "SGD-001-234568",
      "accountType": "Current",
      "balance": "12500.00",
      "currency": "SGD",
      "status": "Active",
      "createdAt": "2026-01-10T08:00:00.000Z",
      "updatedAt": "2026-09-22T00:00:00.000Z"
    }
  ],
  "page": 1,
  "pageSize": 20,
  "totalItems": 2
}
```

### Bob's accounts

```json
{
  "items": [
    {
      "accountId": "ac000000-0000-4000-8000-000000000003",
      "clientId": "c0000000-0000-4000-8000-000000000002",
      "accountNumber": "SGD-002-345678",
      "accountType": "Savings",
      "balance": "12300.00",
      "currency": "SGD",
      "status": "Active",
      "createdAt": "2026-02-14T09:00:00.000Z",
      "updatedAt": "2026-10-08T00:00:00.000Z"
    }
  ],
  "page": 1,
  "pageSize": 20,
  "totalItems": 1
}
```

---

## GET /api/clients/:clientId/transactions — transaction-service

### Alice's transactions (15 total across both accounts)

```json
{
  "items": [
    { "transactionId": "dc000000-0000-4000-8000-000000000001", "clientId": "c0000000-0000-4000-8000-000000000001", "accountId": "ac000000-0000-4000-8000-000000000001", "transactionType": "Deposit",    "amount": "5000.00",  "date": "2026-09-10T00:00:00.000Z", "status": "Completed" },
    { "transactionId": "dc000000-0000-4000-8000-000000000002", "clientId": "c0000000-0000-4000-8000-000000000001", "accountId": "ac000000-0000-4000-8000-000000000001", "transactionType": "Withdrawal", "amount": "1200.00",  "date": "2026-09-11T00:00:00.000Z", "status": "Completed" },
    { "transactionId": "dc000000-0000-4000-8000-000000000003", "clientId": "c0000000-0000-4000-8000-000000000001", "accountId": "ac000000-0000-4000-8000-000000000001", "transactionType": "Deposit",    "amount": "800.00",   "date": "2026-09-12T00:00:00.000Z", "status": "Completed" },
    { "transactionId": "dc000000-0000-4000-8000-000000000004", "clientId": "c0000000-0000-4000-8000-000000000001", "accountId": "ac000000-0000-4000-8000-000000000001", "transactionType": "Withdrawal", "amount": "500.00",   "date": "2026-09-13T00:00:00.000Z", "status": "Completed" },
    { "transactionId": "dc000000-0000-4000-8000-000000000005", "clientId": "c0000000-0000-4000-8000-000000000001", "accountId": "ac000000-0000-4000-8000-000000000001", "transactionType": "Deposit",    "amount": "3000.00",  "date": "2026-09-14T00:00:00.000Z", "status": "Completed" },
    { "transactionId": "dc000000-0000-4000-8000-000000000006", "clientId": "c0000000-0000-4000-8000-000000000001", "accountId": "ac000000-0000-4000-8000-000000000001", "transactionType": "Withdrawal", "amount": "2000.00",  "date": "2026-09-15T00:00:00.000Z", "status": "Completed" },
    { "transactionId": "dc000000-0000-4000-8000-000000000007", "clientId": "c0000000-0000-4000-8000-000000000001", "accountId": "ac000000-0000-4000-8000-000000000001", "transactionType": "Deposit",    "amount": "1500.00",  "date": "2026-09-16T00:00:00.000Z", "status": "Completed" },
    { "transactionId": "dc000000-0000-4000-8000-000000000008", "clientId": "c0000000-0000-4000-8000-000000000001", "accountId": "ac000000-0000-4000-8000-000000000001", "transactionType": "Withdrawal", "amount": "750.00",   "date": "2026-09-17T00:00:00.000Z", "status": "Completed" },
    { "transactionId": "dc000000-0000-4000-8000-000000000009", "clientId": "c0000000-0000-4000-8000-000000000001", "accountId": "ac000000-0000-4000-8000-000000000001", "transactionType": "Deposit",    "amount": "2200.00",  "date": "2026-09-18T00:00:00.000Z", "status": "Completed" },
    { "transactionId": "dc000000-0000-4000-8000-000000000010", "clientId": "c0000000-0000-4000-8000-000000000001", "accountId": "ac000000-0000-4000-8000-000000000001", "transactionType": "Withdrawal", "amount": "300.00",   "date": "2026-09-20T00:00:00.000Z", "status": "Completed" },
    { "transactionId": "dc000000-0000-4000-8000-000000000011", "clientId": "c0000000-0000-4000-8000-000000000001", "accountId": "ac000000-0000-4000-8000-000000000002", "transactionType": "Deposit",    "amount": "10000.00", "date": "2026-09-15T00:00:00.000Z", "status": "Completed" },
    { "transactionId": "dc000000-0000-4000-8000-000000000012", "clientId": "c0000000-0000-4000-8000-000000000001", "accountId": "ac000000-0000-4000-8000-000000000002", "transactionType": "Withdrawal", "amount": "3000.00",  "date": "2026-09-17T00:00:00.000Z", "status": "Completed" },
    { "transactionId": "dc000000-0000-4000-8000-000000000013", "clientId": "c0000000-0000-4000-8000-000000000001", "accountId": "ac000000-0000-4000-8000-000000000002", "transactionType": "Deposit",    "amount": "5000.00",  "date": "2026-09-19T00:00:00.000Z", "status": "Completed" },
    { "transactionId": "dc000000-0000-4000-8000-000000000014", "clientId": "c0000000-0000-4000-8000-000000000001", "accountId": "ac000000-0000-4000-8000-000000000002", "transactionType": "Withdrawal", "amount": "1500.00",  "date": "2026-09-21T00:00:00.000Z", "status": "Completed" },
    { "transactionId": "dc000000-0000-4000-8000-000000000015", "clientId": "c0000000-0000-4000-8000-000000000001", "accountId": "ac000000-0000-4000-8000-000000000002", "transactionType": "Deposit",    "amount": "2000.00",  "date": "2026-09-22T00:00:00.000Z", "status": "Completed" }
  ],
  "page": 1,
  "pageSize": 20,
  "totalItems": 15
}
```

### Bob's transactions (7 total)

```json
{
  "items": [
    { "transactionId": "dc000000-0000-4000-8000-000000000016", "clientId": "c0000000-0000-4000-8000-000000000002", "accountId": "ac000000-0000-4000-8000-000000000003", "transactionType": "Deposit",    "amount": "8000.00",  "date": "2026-10-01T00:00:00.000Z", "status": "Completed" },
    { "transactionId": "dc000000-0000-4000-8000-000000000017", "clientId": "c0000000-0000-4000-8000-000000000002", "accountId": "ac000000-0000-4000-8000-000000000003", "transactionType": "Withdrawal", "amount": "2500.00",  "date": "2026-10-02T00:00:00.000Z", "status": "Completed" },
    { "transactionId": "dc000000-0000-4000-8000-000000000018", "clientId": "c0000000-0000-4000-8000-000000000002", "accountId": "ac000000-0000-4000-8000-000000000003", "transactionType": "Deposit",    "amount": "1000.00",  "date": "2026-10-03T00:00:00.000Z", "status": "Completed" },
    { "transactionId": "dc000000-0000-4000-8000-000000000019", "clientId": "c0000000-0000-4000-8000-000000000002", "accountId": "ac000000-0000-4000-8000-000000000003", "transactionType": "Withdrawal", "amount": "500.00",   "date": "2026-10-04T00:00:00.000Z", "status": "Completed" },
    { "transactionId": "dc000000-0000-4000-8000-000000000020", "clientId": "c0000000-0000-4000-8000-000000000002", "accountId": "ac000000-0000-4000-8000-000000000003", "transactionType": "Deposit",    "amount": "3000.00",  "date": "2026-10-05T00:00:00.000Z", "status": "Completed" },
    { "transactionId": "dc000000-0000-4000-8000-000000000021", "clientId": "c0000000-0000-4000-8000-000000000002", "accountId": "ac000000-0000-4000-8000-000000000003", "transactionType": "Withdrawal", "amount": "1200.00",  "date": "2026-10-06T00:00:00.000Z", "status": "Failed"    },
    { "transactionId": "dc000000-0000-4000-8000-000000000022", "clientId": "c0000000-0000-4000-8000-000000000002", "accountId": "ac000000-0000-4000-8000-000000000003", "transactionType": "Deposit",    "amount": "4500.00",  "date": "2026-10-08T00:00:00.000Z", "status": "Completed" }
  ],
  "page": 1,
  "pageSize": 20,
  "totalItems": 7
}
```
