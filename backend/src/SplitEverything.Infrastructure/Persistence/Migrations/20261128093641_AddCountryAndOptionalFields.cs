using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace SplitEverything.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddCountryAndOptionalFields : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "dismissed_duplicates_json",
                table: "groups",
                type: "jsonb",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "optional_fields_json",
                table: "groups",
                type: "jsonb",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "country_code",
                table: "expenses",
                type: "character varying(2)",
                maxLength: 2,
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "dismissed_duplicates_json",
                table: "groups");

            migrationBuilder.DropColumn(
                name: "optional_fields_json",
                table: "groups");

            migrationBuilder.DropColumn(
                name: "country_code",
                table: "expenses");
        }
    }
}
