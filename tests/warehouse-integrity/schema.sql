-- Synthetic subset of the Warehouse tables. Only used in a disposable container.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE ROLE warehouse_test LOGIN IN ROLE service_role;
CREATE TABLE profiles(id uuid PRIMARY KEY, full_name text, email text, role text, telegram_chat_id text);
CREATE TABLE workspace_memberships(workspace_id uuid, user_id uuid, status text, role text);
CREATE TABLE workspace_role_permissions(workspace_id uuid, role text, permission_key text);
CREATE TABLE warehouse_products(id int PRIMARY KEY, owner_workspace_id uuid NOT NULL, name text, category text,
  entity text DEFAULT 'RLB', warehouse text DEFAULT 'BTN', unit text DEFAULT 'pcs', is_active boolean DEFAULT true,
  sku text, price_list numeric, reorder_threshold numeric, scalev_product_names text[], hpp numeric, vendor text,
  vendor_id int, brand_id int);
CREATE TABLE warehouse_batches(id serial PRIMARY KEY, warehouse_product_id int REFERENCES warehouse_products,
  workspace_id uuid NOT NULL, current_qty numeric, batch_code text NOT NULL, initial_qty numeric, is_active boolean DEFAULT true,
  expired_date date, cost_per_unit numeric, UNIQUE(warehouse_product_id, batch_code));
CREATE TABLE warehouse_transfers(id serial PRIMARY KEY, workspace_id uuid NOT NULL,
  from_entity text NOT NULL, to_entity text NOT NULL, from_warehouse text NOT NULL, to_warehouse text NOT NULL,
  warehouse_product_id int NOT NULL REFERENCES warehouse_products, batch_id int REFERENCES warehouse_batches,
  quantity numeric NOT NULL, transfer_date date NOT NULL DEFAULT CURRENT_DATE, notes text, created_by uuid REFERENCES profiles,
  created_at timestamptz DEFAULT now());
CREATE TABLE warehouse_stock_ledger(id bigserial PRIMARY KEY, warehouse_product_id int REFERENCES warehouse_products,
  batch_id int REFERENCES warehouse_batches, workspace_id uuid NOT NULL, movement_type text, quantity numeric NOT NULL,
  reference_type text, reference_id text, running_balance numeric NOT NULL, created_by uuid, notes text);
CREATE TABLE warehouse_stock_reclass_requests(id int PRIMARY KEY, workspace_id uuid, status text DEFAULT 'requested',
  source_warehouse_product_id int REFERENCES warehouse_products, source_batch_id int REFERENCES warehouse_batches,
  target_warehouse_product_id int REFERENCES warehouse_products, quantity numeric, reason text,
  rejected_by uuid, rejected_at timestamptz, rejection_reason text, approved_by uuid, applied_by uuid, approved_at timestamptz, applied_at timestamptz, updated_at timestamptz, ledger_reference_id text);
CREATE TABLE warehouse_rts_verifications(id int PRIMARY KEY, workspace_id uuid, status text DEFAULT 'pending',
  order_id text, business_code text, order_status text, scope text, notes text, reviewed_by uuid,
  completed_at timestamptz, updated_at timestamptz);
CREATE TABLE warehouse_rts_verification_items(id int PRIMARY KEY, workspace_id uuid,
  verification_id int REFERENCES warehouse_rts_verifications, warehouse_product_id int REFERENCES warehouse_products,
  expected_qty numeric, restock_qty numeric, damaged_qty numeric, target_batch_id int REFERENCES warehouse_batches,
  target_batch_code_snapshot text, notes text, updated_at timestamptz, UNIQUE(verification_id,warehouse_product_id));
CREATE TABLE warehouse_stock_opname_sessions (
  id serial PRIMARY KEY, workspace_id uuid NOT NULL, status text DEFAULT 'counting',
  entity text DEFAULT 'RLB', warehouse text DEFAULT 'BTN', opname_label text DEFAULT 'December',
  completed_at timestamptz
);
CREATE TABLE warehouse_stock_opname (
  id serial PRIMARY KEY, workspace_id uuid NOT NULL, session_id int REFERENCES warehouse_stock_opname_sessions,
  warehouse_product_id int REFERENCES warehouse_products, product_name text, opname_label text DEFAULT 'December',
  sebelum_so numeric DEFAULT 0, sesudah_so numeric, selisih numeric DEFAULT 0,
  is_skipped boolean NOT NULL DEFAULT false, UNIQUE(session_id,warehouse_product_id)
);
GRANT USAGE ON SCHEMA public TO warehouse_test;
GRANT SELECT, UPDATE, INSERT ON ALL TABLES IN SCHEMA public TO warehouse_test;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO warehouse_test;
