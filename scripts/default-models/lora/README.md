# LoRA offline

Đặt tệp `.safetensors` trong thư mục con `sd35` và khai báo trong `registry.json`. Mỗi mục cần `id`, `name`, `file`, `sha256`, `baseModel`, `recommendedWeight`, `enabled`, `source` và `license`.

Ứng dụng không tự tải LoRA từ Internet. Chỉ adapter SD3.5 có checksum đúng mới được kích hoạt; mỗi lượt tối đa hai adapter.

## SD3.5 Large Photorealistic

- Tệp kích hoạt: `sd35/Photorealistic-SD3.5-Large-LoRA.diffusers.safetensors`
- Tệp nguồn giữ nguyên: `sd35/Photorealistic-SD3.5-Large-LoRA.safetensors`
- Nguồn: `prithivMLmods/SD3.5-Large-Photorealistic-LoRA` trên Hugging Face
- Giấy phép: `creativeml-openrail-m`
- SHA-256 bản Diffusers: `21d447c5cb5feed9be369b6cf40d54edaaedd4e3fef600742c7e1cadebcdb8d5`
- SHA-256 bản nguồn: `3415436681766a0e9655443339990bdbd0028cbc035ccc854c0c78086c6fac89`
- Trọng số khởi điểm: `0.60`; từ gợi ý: `photorealistic`
- Trạng thái: bản chuyển đổi thử nghiệm. Công cụ chuyển đổi nằm tại `scripts/convert-kohya-sd3-lora.py`; chỉ chuyển sang baseline sau khi duyệt A/B cùng seed.
