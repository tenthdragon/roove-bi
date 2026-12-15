TRUNCATE warehouse_transfers, warehouse_stock_opname, warehouse_stock_opname_sessions, profiles, workspace_memberships, workspace_role_permissions, warehouse_products, warehouse_batches,
  warehouse_stock_ledger, warehouse_stock_reclass_requests, warehouse_rts_verifications, warehouse_rts_verification_items;
INSERT INTO profiles VALUES ('00000000-0000-4000-8000-000000000011','Web',NULL,'staff',NULL), ('00000000-0000-4000-8000-000000000012','Telegram',NULL,'staff','chat');
INSERT INTO workspace_memberships VALUES (:'a','00000000-0000-4000-8000-000000000012','active','reviewer');
INSERT INTO workspace_role_permissions VALUES (:'a','reviewer','wh:reclass_approve');
INSERT INTO warehouse_products(id,owner_workspace_id,name,category)
  VALUES (1,:'a','Alpha','fg'),(2,:'a','Alpha','bonus'),(3,:'b','Beta','bonus');
INSERT INTO warehouse_batches(id,warehouse_product_id,workspace_id,current_qty,batch_code)
  VALUES (1,1,:'a',10,'LOT'),(2,2,:'a',0,'LOT'),(3,3,:'b',40,'LOT');
INSERT INTO warehouse_stock_ledger(workspace_id,warehouse_product_id,batch_id,quantity,movement_type,reference_type)
  SELECT workspace_id,warehouse_product_id,id,current_qty,'IN','manual' FROM warehouse_batches WHERE current_qty>0;
INSERT INTO warehouse_stock_reclass_requests(id,workspace_id,source_warehouse_product_id,source_batch_id,
  target_warehouse_product_id,quantity,reason) VALUES (7,:'a',1,1,2,2,'test');
INSERT INTO warehouse_rts_verifications(id,workspace_id,order_id,scope) VALUES (8,:'a','RTS-8','post_go_live');
INSERT INTO warehouse_rts_verification_items(id,workspace_id,verification_id,warehouse_product_id,expected_qty)
  VALUES (9,:'a',8,1,2);
SELECT setval('warehouse_batches_id_seq', 3);
