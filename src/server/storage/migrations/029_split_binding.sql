-- 实验配置用 datafactory.params.dataset 指向一份划分。名称在创建时确定，数据集改名后保持不变。
ALTER TABLE split_versions ADD COLUMN binding TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX split_binding ON split_versions(binding COLLATE NOCASE) WHERE binding <> '';
