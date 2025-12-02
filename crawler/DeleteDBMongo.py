from pymongo import MongoClient

# ==============================
#  Kết nối MongoDB
# ==============================
MONGODB_CONNECTION = "mongodb+srv://namvn18800_db:0968271051Tn@cluster0.omaivak.mongodb.net/"

client = MongoClient(MONGODB_CONNECTION)

# Tên database và collection
db = client["news_database"]
collection = db["news_articles"]

# ==============================
#  Timestamp cần xóa
# ==============================
DELETE_BEFORE = "2025-11-20 00:00:00"

def main():
    print("🔍 Đang kiểm tra dữ liệu cần xoá...")

    # Đếm số lượng document cần xóa
    to_delete_count = collection.count_documents({
        "crawl_timestamp": {"$lt": DELETE_BEFORE}
    })

    print(f"📌 Tổng số document sẽ bị xóa: {to_delete_count}")

    if to_delete_count == 0:
        print("✔ Không có dữ liệu nào cần xoá.")
        return

    confirm = input("❗ Bạn có chắc chắn muốn xoá? (yes/no): ")

    if confirm.lower() != "yes":
        print("❌ Hủy xoá.")
        return

    # ==============================
    #  Thực hiện xoá
    # ==============================
    result = collection.delete_many({
    "crawl_timestamp": {"$lt": DELETE_BEFORE}
})

    print(f"🗑 Đã xoá {result.deleted_count} document.")
    print("🎉 Hoàn tất!")

if __name__ == "__main__":
    main()