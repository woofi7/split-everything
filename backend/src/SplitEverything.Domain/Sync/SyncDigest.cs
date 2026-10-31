using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace SplitEverything.Domain.Sync;

public static class SyncDigest
{
    public static string ExpenseLine(Guid id, int revision, decimal amountInBaseCurrency)
        => $"e:{id:D}:{revision.ToString(CultureInfo.InvariantCulture)}:{Cents(amountInBaseCurrency)}";

    public static string SettlementLine(Guid id, decimal amountInBaseCurrency)
        => $"s:{id:D}:{Cents(amountInBaseCurrency)}";

    public static string Of(IEnumerable<string> lines)
    {
        var sorted = lines.OrderBy(line => line, StringComparer.Ordinal);
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(string.Join('\n', sorted)));
        return Convert.ToHexStringLower(bytes);
    }

    private static string Cents(decimal amount)
        => ((long)Math.Round(amount * 100m, MidpointRounding.AwayFromZero)).ToString(CultureInfo.InvariantCulture);
}
