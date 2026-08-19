# Recommender research pipeline

## Muc tieu

Xay dung he thong goi y tin tuc hoc tu hanh vi nguoi dung, co baseline va mo hinh neural de so sanh trong do an.

## Kien truc

```text
Article text
  -> article embedding

User behavior events
  -> weighted user history
  -> user embedding

user embedding + article embedding + dense features
  -> Two-Tower neural recommender
  -> interaction probability
```

## Du lieu hanh vi

Collection: `recommendation_events`

Event types:

- `impression`: bai duoc hien tren feed
- `click`: user bam vao bai
- `read`: user doc du sau/du lau
- `bookmark`: user luu bai
- `reaction`: user react
- `skip`: user thay nhung bo qua

Backend da tu log:

- `GET /api/personalization/feed`: log `impression`
- `POST /api/reading-history`: log `click` hoac `read`
- `PUT /api/reading-history/:articleId/progress`: log `click` hoac `read`
- `POST /api/bookmarks`: log `bookmark`
- `POST /api/reactions`: log `reaction`

App co the gui them:

```http
POST /api/personalization/events
```

## Chay pipeline

### 1. Sinh article embeddings

Fallback hashing embedding:

```bash
npm run ml:generate-embeddings -- --limit 1000
```

Dung pretrained embedding model:

```bash
ARTICLE_EMBEDDING_MODEL=vinai/phobert-base npm run ml:generate-embeddings -- --limit 1000
```

Sau buoc nay article co:

- `embedding`
- `embedding_model`
- `embedding_generated_at`

### 2. Backfill behavior events tu du lieu cu

```bash
npm run rec:backfill-events -- --limit 5000
```

Neu MongoDB Atlas chan IP, can whitelist IP hien tai trong Atlas truoc.

### 3. Build dataset tabular baseline

```bash
npm run rec:build-dataset -- --output data/recommendation_dataset.jsonl
```

Train Logistic Regression baseline:

```bash
npm run ml:train-recommender -- --dataset data/recommendation_dataset.jsonl
```

### 4. Build dataset Two-Tower

```bash
npm run rec:build-two-tower-dataset -- --output data/two_tower_dataset.jsonl
```

Mot row gom:

- `user_embedding`
- `article_embedding`
- `dense_features`
- `label`

### 5. Train Two-Tower neural recommender

```bash
npm run ml:train-two-tower -- --dataset data/two_tower_dataset.jsonl
```

Output:

```text
models/recommender-two-tower/model.pt
models/recommender-two-tower/metrics.json
```

### 6. Dung trong API feed

Rule-based baseline:

```http
GET /api/personalization/feed
```

Two-Tower / embedding fallback:

```http
GET /api/personalization/feed?model=two_tower
```

Neu `models/recommender-two-tower/model.pt` ton tai, backend goi Python inference.
Neu chua co model, backend fallback bang cosine similarity giua `user_embedding` va `article_embedding`.

### 7. Danh gia offline

Chay evaluation:

```bash
npm run ml:evaluate-recommender -- --dataset data/two_tower_dataset.jsonl
```

Output mac dinh:

```text
models/recommender-evaluation.json
```

Sinh bao cao markdown:

```bash
npm run report:recommender
```

Output:

```text
reports/recommender-evaluation.md
```

API xem tinh trang recommendation:

```http
GET /api/stats/recommendation
```

Endpoint nay tra ve:

- Tong so recommendation events.
- Phan bo event type.
- So user co event.
- Coverage article embedding.
- Two-Tower model da san sang hay chua.
- Ket qua evaluation moi nhat neu co.

## Mo hinh so sanh trong bao cao

1. Latest news
2. Trending news
3. Rule-based hybrid
4. Logistic Regression
5. Two-Tower neural recommender
6. Two-Tower + diversity re-ranking

## Metric

- AUC
- Average Precision
- Precision@K
- Recall@K
- NDCG@K
- HitRate@K
- Diversity theo category/source
- Coverage
