using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace SplitEverything.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class EnableCategoryWhereUsed : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                UPDATE groups g
                SET optional_fields_json = COALESCE(g.optional_fields_json, '[]'::jsonb) || '["category"]'::jsonb
                WHERE NOT COALESCE(g.optional_fields_json, '[]'::jsonb) ? 'category'
                  AND EXISTS (
                      SELECT 1 FROM expenses e
                      WHERE e.group_id = g.id AND NOT e.is_deleted AND e.category_key IS NOT NULL);
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                UPDATE groups
                SET optional_fields_json = NULLIF(optional_fields_json - 'category', '[]'::jsonb)
                WHERE optional_fields_json ? 'category';
                """);
        }
    }
}
