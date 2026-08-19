import os

from pymongo import MongoClient


def load_env_file(path: str = ".env") -> None:
    if not os.path.exists(path):
        return
    with open(path, "r", encoding="utf-8") as file:
        for raw_line in file:
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


load_env_file()
MONGODB_CONNECTION = os.getenv("MONGODB_URI")
if not MONGODB_CONNECTION:
    raise RuntimeError("Thiếu MONGODB_URI — đặt trong file .env (cùng thư mục my-api/).")

client = MongoClient(MONGODB_CONNECTION)
db = client[os.getenv("MONGODB_DATABASE", "news_database")]
collection = db["news_articles"]


def main():
    total = collection.count_documents({})
    print(f"Hien co {total} bai bao trong database.")

    if total == 0:
        print("Database da trong, khong can xoa.")
        return

    confirm = input(f"Xac nhan xoa TOAN BO {total} bai bao? (yes/no): ").strip()
    if confirm.lower() != "yes":
        print("Huy xoa.")
        return

    result = collection.delete_many({})
    print(f"Da xoa {result.deleted_count} bai bao.")
    print("Hoan tat. Co the crawl du lieu moi.")


if __name__ == "__main__":
    main()
