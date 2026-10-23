-- client-service dev seed — aligned with mock-core-banking/fixtures/accounts.json
-- Run against the `clients` schema (port 5432).
--
-- BEFORE RUNNING: replace the agent UUID below with your actual Cognito sub.
-- Find it in the Cognito console or run:
--   aws cognito-idp get-user --access-token <your-token> --query 'UserAttributes[?Name==`sub`].Value' --output text
--
-- All 20 clientIds and 33 accountIds are taken verbatim from fixtures/accounts.json
-- so the ingestion Lambda's account-ownership check will pass.

SET search_path TO clients, public;

-- Replace this with the real Cognito sub of the agent running local tests.
-- Used as both assigned_agent_id and created_by for every row below.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'clients' AND tablename = 'client') THEN
    RAISE EXCEPTION 'Run migrations first';
  END IF;
END $$;

-- ─── CLIENTS ────────────────────────────────────────────────────────────────
-- Replace b97a35ec-80a1-70e9-a38b-e208a7677d60 with your Cognito sub in every row, or do a
-- find-and-replace on this file before running it.

INSERT INTO client (
  client_id, assigned_agent_id, created_by,
  full_name, first_name, last_name,
  identity_type, identity_number, date_of_birth, gender,
  nationality, email, phone_number,
  address, city, state, country, postal_code,
  employment_status, occupation, employer_name,
  source_of_income, annual_income_bracket,
  status, verification_status,
  created_at, updated_at
) VALUES

-- 1 · active · 1 account
('94aa3bff-595f-46ff-9761-1f4ee0cb1e6b', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'Tan Wei Ming', 'Wei Ming', 'Tan',
 'NRIC', 'S8201234A', '1982-03-15', 'Male',
 'Singaporean', 'tanweiming@seedtest.local', '+6590000001',
 '12 Orchard Road', 'Singapore', 'Singapore', 'Singapore', '238888',
 'Employed', 'Software Engineer', 'Tech Solutions Pte Ltd',
 'Salary', 'SGD 75,000–99,999',
 'Active', 'Verified', '2024-01-10T08:00:00Z', '2024-01-10T08:00:00Z'),

-- 2 · active · 2 accounts
('920a9cfc-c4b0-4f71-8627-45e64fed9189', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'Priya Sharma', 'Priya', 'Sharma',
 'Passport', 'P1234567B', '1990-07-22', 'Female',
 'Indian', 'priyasharma@seedtest.local', '+6590000002',
 '34 Bukit Timah Road', 'Singapore', 'Singapore', 'Singapore', '229719',
 'Employed', 'Financial Analyst', 'Capital Markets Ltd',
 'Salary', 'SGD 100,000–149,999',
 'Active', 'Verified', '2024-01-11T08:00:00Z', '2024-01-11T08:00:00Z'),

-- 3 · active · 3 accounts (1 Closed)
('6560d8c2-a8c4-44dd-9999-0f5d25c6f5b2', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'David Lim Beng Huat', 'Beng Huat', 'Lim',
 'NRIC', 'S7503456C', '1975-11-08', 'Male',
 'Singaporean', 'davidlim@seedtest.local', '+6590000003',
 '88 Marina Bay Avenue', 'Singapore', 'Singapore', 'Singapore', '018956',
 'Self-Employed', 'Business Owner', 'Lim Trading Co',
 'Business Income', 'SGD 150,000 and above',
 'Active', 'Verified', '2024-01-12T08:00:00Z', '2024-01-12T08:00:00Z'),

-- 4 · active · 1 account
('b50104ba-3a2c-4e23-ad36-cce4eb9ce3b5', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'Sarah Johnson', 'Sarah', 'Johnson',
 'Passport', 'P9876543D', '1988-05-30', 'Female',
 'British', 'sarahjohnson@seedtest.local', '+6590000004',
 '5 Sentosa Cove', 'Singapore', 'Singapore', 'Singapore', '098297',
 'Employed', 'Marketing Director', 'Global Brands Asia',
 'Salary', 'SGD 100,000–149,999',
 'Active', 'Verified', '2024-01-13T08:00:00Z', '2024-01-13T08:00:00Z'),

-- 5 · active · 2 accounts
('fd632b3d-d117-4c03-aa2f-2aa2f5b1e0d6', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'Chen Jia Wei', 'Jia Wei', 'Chen',
 'NRIC', 'S9112345E', '1991-02-14', 'Male',
 'Singaporean', 'chenjiawei@seedtest.local', '+6590000005',
 '22 Tanjong Pagar Plaza', 'Singapore', 'Singapore', 'Singapore', '082022',
 'Employed', 'Data Scientist', 'AI Analytics Corp',
 'Salary', 'SGD 75,000–99,999',
 'Active', 'Verified', '2024-01-14T08:00:00Z', '2024-01-14T08:00:00Z'),

-- 6 · active · 1 account
('5bb89904-1dcf-48df-b132-550c9ff44811', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'Ahmad bin Razali', 'Ahmad', 'Razali',
 'NRIC', 'S8456789F', '1984-09-03', 'Male',
 'Singaporean', 'ahmadrazali@seedtest.local', '+6590000006',
 '67 Geylang Road', 'Singapore', 'Singapore', 'Singapore', '389224',
 'Employed', 'Civil Engineer', 'BuildRight Construction',
 'Salary', 'SGD 50,000–74,999',
 'Active', 'Verified', '2024-01-15T08:00:00Z', '2024-01-15T08:00:00Z'),

-- 7 · active · 2 accounts (1 Inactive → Active in CRM)
('d6f6a601-f9f0-41ef-af82-fd11e13a6a5c', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'Lee Mei Lin', 'Mei Lin', 'Lee',
 'NRIC', 'S8734567G', '1987-12-25', 'Female',
 'Singaporean', 'leemeilin@seedtest.local', '+6590000007',
 '101 Thomson Road', 'Singapore', 'Singapore', 'Singapore', '307591',
 'Employed', 'Nurse', 'Singapore General Hospital',
 'Salary', 'SGD 50,000–74,999',
 'Active', 'Verified', '2024-01-16T08:00:00Z', '2024-01-16T08:00:00Z'),

-- 8 · active · 3 accounts
('a16f51ad-c2aa-4606-9163-1c8581350679', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'Rajesh Kumar', 'Rajesh', 'Kumar',
 'Passport', 'P2345678H', '1979-06-18', 'Male',
 'Indian', 'rajeshkumar@seedtest.local', '+6590000008',
 '15 Cecil Street', 'Singapore', 'Singapore', 'Singapore', '049704',
 'Self-Employed', 'Consultant', 'Kumar Advisory Services',
 'Business Income', 'SGD 150,000 and above',
 'Active', 'Verified', '2024-01-17T08:00:00Z', '2024-01-17T08:00:00Z'),

-- 9 · declining · 1 account
('e746b7d5-b2e1-43ec-85ed-797aee605654', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'Michael Tan Jun Hao', 'Jun Hao', 'Tan',
 'NRIC', 'S8512345I', '1985-04-20', 'Male',
 'Singaporean', 'michaeltan@seedtest.local', '+6590000009',
 '30 Clementi Avenue 2', 'Singapore', 'Singapore', 'Singapore', '129814',
 'Employed', 'Sales Manager', 'Retail Holdings Pte Ltd',
 'Salary', 'SGD 50,000–74,999',
 'Active', 'Verified', '2024-02-01T08:00:00Z', '2024-02-01T08:00:00Z'),

-- 10 · declining · 2 accounts (1 Pending → Active in CRM)
('90bd9d84-433b-40e4-b4c5-8d3b4a69df4d', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'Lisa Wong Siew Ling', 'Siew Ling', 'Wong',
 'NRIC', 'S9223456J', '1992-08-11', 'Female',
 'Singaporean', 'lisawong@seedtest.local', '+6590000010',
 '8 Tampines Street 21', 'Singapore', 'Singapore', 'Singapore', '529141',
 'Employed', 'Teacher', 'Tampines Secondary School',
 'Salary', 'SGD 30,000–49,999',
 'Active', 'Verified', '2024-02-02T08:00:00Z', '2024-02-02T08:00:00Z'),

-- 11 · declining · 1 account
('d99feaea-f7b3-4e3c-9b48-5ae6de0b3908', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'James Ng Wei Jie', 'Wei Jie', 'Ng',
 'NRIC', 'S8034567K', '1980-01-30', 'Male',
 'Singaporean', 'jamesng@seedtest.local', '+6590000011',
 '50 Jurong East Street 13', 'Singapore', 'Singapore', 'Singapore', '609268',
 'Employed', 'Logistics Coordinator', 'Port Logistics Asia',
 'Salary', 'SGD 30,000–49,999',
 'Active', 'Verified', '2024-02-03T08:00:00Z', '2024-02-03T08:00:00Z'),

-- 12 · declining · 2 accounts
('9c139156-0ea6-4bf3-b41b-c55d30f83088', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'Hui Ling Chen', 'Hui Ling', 'Chen',
 'NRIC', 'S9345678L', '1993-10-05', 'Female',
 'Singaporean', 'huilingchen@seedtest.local', '+6590000012',
 '77 Bishan Street 22', 'Singapore', 'Singapore', 'Singapore', '570077',
 'Employed', 'Accountant', 'Deloitte Singapore',
 'Salary', 'SGD 50,000–74,999',
 'Active', 'Verified', '2024-02-04T08:00:00Z', '2024-02-04T08:00:00Z'),

-- 13 · dormant · 1 account
('2abcd3cc-da05-4240-8155-35c295756130', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'Robert Koh Boon Seng', 'Boon Seng', 'Koh',
 'NRIC', 'S6512345M', '1965-07-04', 'Male',
 'Singaporean', 'robertkoh@seedtest.local', '+6590000013',
 '19 Pasir Ris Drive 1', 'Singapore', 'Singapore', 'Singapore', '510019',
 'Retired', NULL, NULL,
 'Pension', 'Below SGD 30,000',
 'Active', 'Verified', '2024-02-05T08:00:00Z', '2024-02-05T08:00:00Z'),

-- 14 · dormant · 1 account
('92443655-5b0a-4b07-9395-5361a28d5765', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'Fatimah Binte Omar', 'Fatimah', 'Omar',
 'NRIC', 'S7056789N', '1970-03-17', 'Female',
 'Singaporean', 'fatimahomar@seedtest.local', '+6590000014',
 '23 Woodlands Ring Road', 'Singapore', 'Singapore', 'Singapore', '737960',
 'Unemployed', NULL, NULL,
 'Family Support', 'Below SGD 30,000',
 'Active', 'Verified', '2024-02-06T08:00:00Z', '2024-02-06T08:00:00Z'),

-- 15 · dormant · 2 accounts
('5d486800-ec25-4ea2-a6a6-fe783def9115', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'Liang Xiao Ming', 'Xiao Ming', 'Liang',
 'Passport', 'P3456789O', '1978-11-22', 'Male',
 'Chinese', 'liangxiaoming@seedtest.local', '+6590000015',
 '45 Yishun Avenue 6', 'Singapore', 'Singapore', 'Singapore', '768925',
 'Employed', 'Restaurant Owner', 'Golden Palace Pte Ltd',
 'Business Income', 'SGD 30,000–49,999',
 'Active', 'Verified', '2024-02-07T08:00:00Z', '2024-02-07T08:00:00Z'),

-- 16 · dormant · 1 account
('6fbdc127-2acc-4692-8bf4-8ca57dfc400f', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'Patricia Goh Lay Hoon', 'Lay Hoon', 'Goh',
 'NRIC', 'S6734567P', '1967-05-09', 'Female',
 'Singaporean', 'patriciagoh@seedtest.local', '+6590000016',
 '3 Hougang Street 52', 'Singapore', 'Singapore', 'Singapore', '538717',
 'Retired', NULL, NULL,
 'Investments', 'SGD 30,000–49,999',
 'Active', 'Verified', '2024-02-08T08:00:00Z', '2024-02-08T08:00:00Z'),

-- 17 · failing · 2 accounts
('4948b59d-0b2a-423d-82e6-ba673ee56696', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'Kevin Tay Zhi Hao', 'Zhi Hao', 'Tay',
 'NRIC', 'S9456789Q', '1994-08-28', 'Male',
 'Singaporean', 'kevintay@seedtest.local', '+6590000017',
 '62 Sengkang East Way', 'Singapore', 'Singapore', 'Singapore', '544692',
 'Employed', 'Delivery Driver', 'Grab Singapore',
 'Salary', 'Below SGD 30,000',
 'Active', 'Verified', '2024-03-01T08:00:00Z', '2024-03-01T08:00:00Z'),

-- 18 · failing · 1 account
('84b5535a-ff3a-471e-bea3-0ab1b33fe5c4', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'Nurul Ain Binte Hassan', 'Nurul Ain', 'Hassan',
 'NRIC', 'S9567890R', '1995-01-15', 'Female',
 'Singaporean', 'nurulain@seedtest.local', '+6590000018',
 '11 Punggol Place', 'Singapore', 'Singapore', 'Singapore', '828721',
 'Student', NULL, NULL,
 'Family Support', 'Below SGD 30,000',
 'Active', 'Verified', '2024-03-02T08:00:00Z', '2024-03-02T08:00:00Z'),

-- 19 · failing · 1 account
('1e36c384-dca0-45fe-8715-a79245215b80', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'Steven Ong Wee Kiat', 'Wee Kiat', 'Ong',
 'NRIC', 'S8167890S', '1981-06-06', 'Male',
 'Singaporean', 'stevenong@seedtest.local', '+6590000019',
 '38 Serangoon North Avenue 3', 'Singapore', 'Singapore', 'Singapore', '554536',
 'Unemployed', NULL, NULL,
 'Family Support', 'Below SGD 30,000',
 'Active', 'Verified', '2024-03-03T08:00:00Z', '2024-03-03T08:00:00Z'),

-- 20 · failing · 3 accounts (1 Closed)
('e393961e-88ed-4a8a-872e-e9dbd67fb251', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', 'b97a35ec-80a1-70e9-a38b-e208a7677d60',
 'Michelle Yeo Ai Ling', 'Ai Ling', 'Yeo',
 'NRIC', 'S8878901T', '1988-09-19', 'Female',
 'Singaporean', 'michelleyeo@seedtest.local', '+6590000020',
 '9 Boon Lay Place', 'Singapore', 'Singapore', 'Singapore', '640009',
 'Employed', 'Retail Assistant', 'Fairprice Group',
 'Salary', 'Below SGD 30,000',
 'Active', 'Verified', '2024-03-04T08:00:00Z', '2024-03-04T08:00:00Z');


-- ─── ACCOUNTS ───────────────────────────────────────────────────────────────
-- All 33 accounts from fixtures/accounts.json, using the same UUIDs.
-- accountStatus "Inactive" and "Pending" → mapped to 'Active' (not in CRM constraint).
-- accountStatus "Closed" → kept as 'Closed'.
-- currency defaults to SGD; Business accounts use USD for variety.

-- columns: account_id, client_id, account_type, currency, branch_id, status, created_by, opened_at, initial_deposit, closure_reason
INSERT INTO account (account_id, client_id, account_type, currency, branch_id, status, created_by, opened_at, initial_deposit, closure_reason)
VALUES

-- client 1 (94aa3bff)
('008205da-f39b-4ce8-9bc1-ea75ca6cddbf', '94aa3bff-595f-46ff-9761-1f4ee0cb1e6b', 'Savings',  'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-01-10T08:00:00Z', 1000.00, NULL),

-- client 2 (920a9cfc)
('d98d5724-29ee-4bd0-8af0-99ef55aed055', '920a9cfc-c4b0-4f71-8627-45e64fed9189', 'Savings',  'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-01-11T08:00:00Z', 1000.00, NULL),
('e3a9e9c2-c050-4cab-aa68-1a5d592a63c0', '920a9cfc-c4b0-4f71-8627-45e64fed9189', 'Checking', 'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-01-11T09:00:00Z', 500.00,  NULL),

-- client 3 (6560d8c2)
('d8c746e9-2b45-434c-ae56-449259ec68e5', '6560d8c2-a8c4-44dd-9999-0f5d25c6f5b2', 'Savings',  'SGD', 'SGP-MAIN', 'Active',  'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-01-12T08:00:00Z', 5000.00, NULL),
('d4856e41-62ef-43d2-9d97-01eb6e1c2a8f', '6560d8c2-a8c4-44dd-9999-0f5d25c6f5b2', 'Checking', 'SGD', 'SGP-MAIN', 'Closed', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-01-12T09:00:00Z', 500.00,  'Account closed by client request'),
('df33dcb1-e191-4433-bf2c-4e0275d9de55', '6560d8c2-a8c4-44dd-9999-0f5d25c6f5b2', 'Business', 'USD', 'SGP-MAIN', 'Active',  'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-01-12T10:00:00Z', 10000.00, NULL),

-- client 4 (b50104ba)
('4f92ad35-9cad-4d1a-aedf-e6aefce3789f', 'b50104ba-3a2c-4e23-ad36-cce4eb9ce3b5', 'Savings',  'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-01-13T08:00:00Z', 1000.00, NULL),

-- client 5 (fd632b3d)
('0fa82bab-4036-44df-aad4-e2e886988d1a', 'fd632b3d-d117-4c03-aa2f-2aa2f5b1e0d6', 'Savings',  'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-01-14T08:00:00Z', 1000.00, NULL),
('d3054337-ffc7-4584-93ca-ff9cededd6c9', 'fd632b3d-d117-4c03-aa2f-2aa2f5b1e0d6', 'Checking', 'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-01-14T09:00:00Z', 500.00,  NULL),

-- client 6 (5bb89904)
('ac2a9afa-c3e9-47c9-b9c0-833ad2bb6af6', '5bb89904-1dcf-48df-b132-550c9ff44811', 'Savings',  'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-01-15T08:00:00Z', 1000.00, NULL),

-- client 7 (d6f6a601) — Inactive in fixture → Active in CRM
('eeb4a615-bc76-47f1-932b-5da9f9cc6810', 'd6f6a601-f9f0-41ef-af82-fd11e13a6a5c', 'Savings',  'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-01-16T08:00:00Z', 1000.00, NULL),
('e112383f-883e-4b71-b4d6-cd736477a953', 'd6f6a601-f9f0-41ef-af82-fd11e13a6a5c', 'Checking', 'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-01-16T09:00:00Z', 500.00,  NULL),

-- client 8 (a16f51ad)
('9ead3c45-d37b-4592-bd84-1eb0a053d2f3', 'a16f51ad-c2aa-4606-9163-1c8581350679', 'Savings',  'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-01-17T08:00:00Z', 2000.00, NULL),
('49e29e94-970d-45f6-a0c9-f57583f807cd', 'a16f51ad-c2aa-4606-9163-1c8581350679', 'Checking', 'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-01-17T09:00:00Z', 500.00,  NULL),
('d038393f-cab5-4381-a252-1777f6a99e96', 'a16f51ad-c2aa-4606-9163-1c8581350679', 'Business', 'USD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-01-17T10:00:00Z', 10000.00, NULL),

-- client 9 (e746b7d5) · declining
('5b9da500-6b40-4df5-9142-a9ff1fcdaf54', 'e746b7d5-b2e1-43ec-85ed-797aee605654', 'Savings',  'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-02-01T08:00:00Z', 1000.00, NULL),

-- client 10 (90bd9d84) · declining — Pending in fixture → Active in CRM
('8d5a0b23-1c44-439b-abd3-4feb20861886', '90bd9d84-433b-40e4-b4c5-8d3b4a69df4d', 'Savings',  'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-02-02T08:00:00Z', 1000.00, NULL),
('64091ad5-c86a-47ba-9a2f-908e7b28c81a', '90bd9d84-433b-40e4-b4c5-8d3b4a69df4d', 'Checking', 'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-02-02T09:00:00Z', 500.00,  NULL),

-- client 11 (d99feaea) · declining
('8c40b508-03b0-4625-845a-e82994fc3c12', 'd99feaea-f7b3-4e3c-9b48-5ae6de0b3908', 'Savings',  'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-02-03T08:00:00Z', 1000.00, NULL),

-- client 12 (9c139156) · declining
('c24696ae-51e2-4996-af87-29d7de3ccd4a', '9c139156-0ea6-4bf3-b41b-c55d30f83088', 'Savings',  'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-02-04T08:00:00Z', 1000.00, NULL),
('c74549ed-7382-44db-acea-36feb93d5cd3', '9c139156-0ea6-4bf3-b41b-c55d30f83088', 'Checking', 'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-02-04T09:00:00Z', 500.00,  NULL),

-- client 13 (2abcd3cc) · dormant
('b2410f07-1327-4bda-884f-e281a8392a12', '2abcd3cc-da05-4240-8155-35c295756130', 'Savings',  'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-02-05T08:00:00Z', 1000.00, NULL),

-- client 14 (92443655) · dormant
('a816a827-4488-49de-8e86-3792fa02cad0', '92443655-5b0a-4b07-9395-5361a28d5765', 'Savings',  'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-02-06T08:00:00Z', 1000.00, NULL),

-- client 15 (5d486800) · dormant
('dd09c61d-1535-4002-8d77-2a4b69fb9412', '5d486800-ec25-4ea2-a6a6-fe783def9115', 'Savings',  'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-02-07T08:00:00Z', 1000.00, NULL),
('1bcf59b9-eb49-4725-9cb2-c118cbd32538', '5d486800-ec25-4ea2-a6a6-fe783def9115', 'Checking', 'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-02-07T09:00:00Z', 500.00,  NULL),

-- client 16 (6fbdc127) · dormant
('164b3e78-5706-4270-9f72-cdfbddb97a0d', '6fbdc127-2acc-4692-8bf4-8ca57dfc400f', 'Savings',  'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-02-08T08:00:00Z', 1000.00, NULL),

-- client 17 (4948b59d) · failing
('c03f3f5b-3c3c-4839-b7f2-c0bee191461b', '4948b59d-0b2a-423d-82e6-ba673ee56696', 'Savings',  'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-03-01T08:00:00Z', 500.00,  NULL),
('2fa066c6-5d27-4518-9cb8-eaf71ecc701c', '4948b59d-0b2a-423d-82e6-ba673ee56696', 'Checking', 'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-03-01T09:00:00Z', 200.00,  NULL),

-- client 18 (84b5535a) · failing
('d45a2aa6-9e15-4f16-ada7-cc1b360e061d', '84b5535a-ff3a-471e-bea3-0ab1b33fe5c4', 'Savings',  'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-03-02T08:00:00Z', 500.00,  NULL),

-- client 19 (1e36c384) · failing
('f0fefb52-af04-46a6-9585-66597cc15dbd', '1e36c384-dca0-45fe-8715-a79245215b80', 'Savings',  'SGD', 'SGP-MAIN', 'Active', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-03-03T08:00:00Z', 500.00,  NULL),

-- client 20 (e393961e) · failing (Business Closed in fixture)
('99cadb27-026a-4616-8301-d26b78932d08', 'e393961e-88ed-4a8a-872e-e9dbd67fb251', 'Savings',  'SGD', 'SGP-MAIN', 'Active',  'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-03-04T08:00:00Z', 500.00,  NULL),
('24ae62bf-b13e-4643-b696-66eb2a6dff18', 'e393961e-88ed-4a8a-872e-e9dbd67fb251', 'Checking', 'SGD', 'SGP-MAIN', 'Active',  'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-03-04T09:00:00Z', 200.00,  NULL),
('b1343b96-93e5-4f15-b5c8-5bc5c2c51a68', 'e393961e-88ed-4a8a-872e-e9dbd67fb251', 'Business', 'USD', 'SGP-MAIN', 'Closed', 'b97a35ec-80a1-70e9-a38b-e208a7677d60', '2024-03-04T10:00:00Z', 5000.00, 'Account closed by client request');
