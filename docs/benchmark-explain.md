# Báo cáo Đo đạc Tối ưu Query (`EXPLAIN ANALYZE`) trên 500.000 bản ghi

## 1. Bối cảnh đo đạc

- **Dữ liệu thật trong PostgreSQL 16**: `53 users`, `20 projects`, `500.000 tasks` (Dự án #1 chứa `150.000 tasks`), `1.000.000 task_logs`.
- **Câu truy vấn mục tiêu** (đại diện cho `GET /api/v1/tasks?projectId=1&status=IN_PROGRESS&limit=20`):

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, project_id, assignee_id, title, priority, status, created_at
FROM tasks
WHERE project_id = 1 AND status = 'IN_PROGRESS'
ORDER BY created_at DESC, id DESC
LIMIT 20;
```

- **Quy tắc đo công bằng**: Chạy `ANALYZE tasks;` sau mỗi thay đổi, chạy làm ấm (warmup) lần 1 và lấy kết quả đo ở **lần 2** để loại bỏ sai lệch do ổ đĩa vs RAM cache.

---

## 2. Kết quả TRƯỚC khi tối ưu (Before — Chưa có Composite Index)

Lệnh mô phỏng lỗi quên đánh Index khóa ngoại và cột sắp xếp:

```sql
DROP INDEX IF EXISTS idx_tasks_project_status_created_id;
DROP INDEX IF EXISTS idx_tasks_created_id;
ANALYZE tasks;
```

**Execution Plan thu được (lần 2 sau làm ấm):**

```text
 Limit  (cost=13217.17..13219.50 rows=20 width=56) (actual time=22.641..27.654 rows=20 loops=1)
   Buffers: shared hit=8622
   ->  Gather Merge  (cost=13217.17..18094.17 rows=41800 width=56) (actual time=22.640..27.649 rows=20 loops=1)
         Workers Planned: 2
         Workers Launched: 2
         Buffers: shared hit=8622
         ->  Sort  (cost=12217.14..12269.39 rows=20900 width=56) (actual time=19.894..19.896 rows=20 loops=3)
               Sort Key: created_at DESC, id DESC
               Sort Method: top-N heapsort  Memory: 27kB
               Buffers: shared hit=8622
               Worker 0:  Sort Method: top-N heapsort  Memory: 27kB
               Worker 1:  Sort Method: top-N heapsort  Memory: 27kB
               ->  Parallel Seq Scan on tasks  (cost=0.00..11661.00 rows=20900 width=56) (actual time=0.009..16.262 rows=16667 loops=3)
                     Filter: ((project_id = 1) AND (status = 'IN_PROGRESS'::"TaskStatus"))
                     Rows Removed by Filter: 150000
                     Buffers: shared hit=8536
 Planning Time: 0.101 ms
 Execution Time: 27.716 ms
```

**Phân tích điểm nghẽn:**
- PostgreSQL phải chạy `Parallel Seq Scan` (đọc càn toàn bộ 500.000 dòng của bảng `tasks`).
- `Rows Removed by Filter: 150000` trên mỗi worker (`loops=3`) -> đọc lên rồi vứt bỏ tới `450.000` dòng thừa.
- Phải tốn thêm bước `Sort` (`top-N heapsort`) trên 50.000 dòng lọc được rồi mới cắt `LIMIT 20`.
- Tổng số trang dữ liệu phải đọc: **`8.622` trang** (~69 MB).

---

## 3. Kết quả SAU khi tối ưu (After — Đánh Composite Index đúng thứ tự cột)

Lệnh tạo Index chuẩn production (không khóa thao tác ghi vào bảng):

```sql
CREATE INDEX CONCURRENTLY idx_tasks_project_status_created_id
  ON tasks (project_id, status, created_at DESC, id DESC);
ANALYZE tasks;
```

**Execution Plan thu được (lần 2 sau làm ấm):**

```text
 Limit  (cost=0.42..11.47 rows=20 width=56) (actual time=0.021..0.026 rows=20 loops=1)
   Buffers: shared hit=4
   ->  Index Scan using idx_tasks_project_status_created_id on tasks  (cost=0.42..27739.73 rows=50221 width=56) (actual time=0.021..0.024 rows=20 loops=1)
         Index Cond: ((project_id = 1) AND (status = 'IN_PROGRESS'::"TaskStatus"))
         Buffers: shared hit=4
 Planning Time: 0.054 ms
 Execution Time: 0.046 ms
```

**Lý do nhanh vượt trội:**
- 2 cột lọc dấu bằng (`project_id`, `status`) đặt **trước** 2 cột sắp xếp (`created_at DESC, id DESC`).
- Bước `Sort` **biến mất hoàn toàn** vì cây B-Tree đã sắp xếp sẵn thứ tự giảm dần, PostgreSQL chỉ cần lấy đúng 20 dòng đầu rồi dừng (`Limit`).
- Không bỏ đi bất kỳ dòng thừa nào (`Rows Removed by Filter = 0`).

---

## 4. Bảng so sánh tóm tắt (Dùng trực tiếp cho Slide)

| Chỉ số đo | Trước khi tối ưu (Before) | Sau khi tối ưu (After) | Mức cải thiện |
| :--- | :--- | :--- | :--- |
| Kế hoạch thực thi (Plan) | `Parallel Seq Scan` + `Sort` | `Index Scan` (bỏ hẳn `Sort`) | Không quét bảng, không sort |
| Dòng đọc thừa (Removed) | `450.000` dòng (`150k × 3 loops`) | `0` dòng | Giảm 100% |
| Số trang bộ nhớ (`Buffers`) | `8.622` trang (~69 MB) | `4` trang (32 KB) | Giảm **2.155 lần** |
| Thời gian chạy (`Execution Time`) | **`27.716 ms`** | **`0.046 ms`** | Nhanh hơn **~602 lần** |
