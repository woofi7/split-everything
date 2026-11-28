using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using SplitEverything.Application.Common;
using SplitEverything.Application.Contracts.Import;
using UglyToad.PdfPig;
using UglyToad.PdfPig.Content;

namespace SplitEverything.Infrastructure.Import;

public static partial class GrabStatementReader
{
    private static readonly Dictionary<string, (string Country, TimeSpan Offset)> Regions = new()
    {
        ["THB"] = ("TH", TimeSpan.FromHours(7)),
        ["VND"] = ("VN", TimeSpan.FromHours(7)),
        ["KHR"] = ("KH", TimeSpan.FromHours(7)),
        ["IDR"] = ("ID", TimeSpan.FromHours(7)),
        ["SGD"] = ("SG", TimeSpan.FromHours(8)),
        ["MYR"] = ("MY", TimeSpan.FromHours(8)),
        ["PHP"] = ("PH", TimeSpan.FromHours(8)),
        ["MMK"] = ("MM", new TimeSpan(6, 30, 0)),
    };

    [GeneratedRegex(@"^\d{1,2}$")]
    private static partial Regex Day();

    [GeneratedRegex(@"^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$", RegexOptions.IgnoreCase)]
    private static partial Regex Month();

    [GeneratedRegex(@"^(\d{4}),?$")]
    private static partial Regex Year();

    [GeneratedRegex(@"^(\d{1,2}):(\d{2})\s*(AM|PM)$", RegexOptions.IgnoreCase)]
    private static partial Regex Time();

    [GeneratedRegex(@"^[A-Z0-9-]+$")]
    private static partial Regex CodePart();

    [GeneratedRegex(@"A-[A-Z0-9]{6,}")]
    private static partial Regex BookingCode();

    [GeneratedRegex(@"^[A-Z]{3}$")]
    private static partial Regex CurrencyCode();

    [GeneratedRegex(@"^\d[\d,]*(\.\d+)?$")]
    private static partial Regex Number();

    [GeneratedRegex(@"Total\s+Trips:?\s*(\d+)", RegexOptions.IgnoreCase)]
    private static partial Regex TotalTrips();

    private sealed record Token(string Text, double Left, double Right, double Y);

    private sealed record Columns(double Booking, double Pickup, double Dropoff, double Fleet, double Currency, double Amount);

    public static GrabStatementDto Read(Stream pdf)
    {
        PdfDocument document;
        try
        {
            document = PdfDocument.Open(pdf);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            throw new ValidationException("That file could not be read as a PDF.");
        }

        using (document)
        {
            var rides = new List<GrabRideDto>();
            Columns? columns = null;
            int? declared = null;

            foreach (var page in document.GetPages())
            {
                var tokens = page.GetWords()
                    .Select(word => new Token(Normalize(word.Text), word.BoundingBox.Left, word.BoundingBox.Right,
                        Math.Round(word.Letters.Count > 0 ? word.Letters[0].StartBaseLine.Y : word.BoundingBox.Bottom, 1)))
                    .Where(token => token.Text.Length > 0)
                    .ToList();

                declared ??= ReadDeclaredTrips(tokens);

                var header = FindHeader(tokens);
                if (header is not null) columns = header.Value.Columns;
                if (columns is null) continue;

                var below = header?.Y ?? double.MaxValue;
                rides.AddRange(ReadRows(tokens.Where(token => token.Y < below - 1).ToList(), columns));
            }

            if (columns is null)
                throw new ValidationException("This does not look like a Grab statement: no table of trips was found.");

            return new GrabStatementDto(
                rides.GroupBy(ride => ride.BookingCode).Select(group => group.First()).ToList(),
                declared);
        }
    }

    public static string Normalize(string text)
    {
        var builder = new StringBuilder(text.Length);

        foreach (var character in text)
        {
            builder.Append(character switch
            {
                >= '' and <= '' => (char)('0' + (character - '')),
                '' => ',',
                '' => '.',
                '' => ':',
                _ when char.GetUnicodeCategory(character) == UnicodeCategory.PrivateUse => '\0',
                _ => character
            });
        }

        return builder.ToString().Replace("\0", string.Empty).Trim();
    }

    private static int? ReadDeclaredTrips(List<Token> tokens)
    {
        var text = string.Join(' ', tokens.OrderByDescending(t => t.Y).ThenBy(t => t.Left).Select(t => t.Text));
        var match = TotalTrips().Match(text);
        return match.Success ? int.Parse(match.Groups[1].Value, CultureInfo.InvariantCulture) : null;
    }

    private static (double Y, Columns Columns)? FindHeader(List<Token> tokens)
    {
        var booking = tokens.FirstOrDefault(t => t.Text == "Booking"
                                                 && tokens.Any(o => o.Text == "Code" && Math.Abs(o.Y - t.Y) < 2));
        if (booking is null) return null;

        var line = tokens.Where(t => Math.Abs(t.Y - booking.Y) < 2).ToList();

        double? At(string word) => line.FirstOrDefault(t => t.Text.StartsWith(word, StringComparison.OrdinalIgnoreCase))?.Left;

        var pickup = At("Pick-up");
        var dropoff = At("Drop-off");
        var fleet = At("Fleet");
        var currency = At("Currency");
        var amount = line.Where(t => t.Text == "Amount").Select(t => (double?)t.Left).LastOrDefault();

        if (pickup is null || dropoff is null || fleet is null || currency is null || amount is null) return null;

        return (booking.Y, new Columns(booking.Left, pickup.Value, dropoff.Value, fleet.Value, currency.Value, amount.Value));
    }

    private static IEnumerable<GrabRideDto> ReadRows(List<Token> tokens, Columns columns)
    {
        const double Slack = 2;

        var dateColumn = tokens.Where(t => t.Left < columns.Booking - Slack).ToList();

        var anchors = new List<(DateOnly Date, TimeOnly Time, double Center)>();
        foreach (var day in dateColumn.Where(t => Day().IsMatch(t.Text)))
        {
            var sameLine = dateColumn.Where(t => Math.Abs(t.Y - day.Y) < 1.5 && t.Left > day.Left)
                .OrderBy(t => t.Left).ToList();
            if (sameLine.Count < 2 || !Month().IsMatch(sameLine[0].Text)) continue;

            var year = Year().Match(sameLine[1].Text);
            if (!year.Success) continue;

            var timeToken = dateColumn
                .Where(t => t.Y < day.Y && day.Y - t.Y < 16)
                .OrderByDescending(t => t.Y)
                .GroupBy(t => t.Y)
                .Select(g => string.Concat(g.OrderBy(t => t.Left).Select(t => t.Text)))
                .Select(text => Time().Match(text))
                .FirstOrDefault(match => match.Success);
            if (timeToken is null) continue;

            var parsed = DateTime.ParseExact($"{day.Text.PadLeft(2, '0')} {sameLine[0].Text} {year.Groups[1].Value}",
                "dd MMM yyyy", CultureInfo.InvariantCulture);

            var hour = int.Parse(timeToken.Groups[1].Value, CultureInfo.InvariantCulture) % 12;
            if (timeToken.Groups[3].Value.Equals("PM", StringComparison.OrdinalIgnoreCase)) hour += 12;
            var minute = int.Parse(timeToken.Groups[2].Value, CultureInfo.InvariantCulture);

            var timeY = dateColumn.Where(t => t.Y < day.Y && day.Y - t.Y < 16).Max(t => t.Y);
            anchors.Add((DateOnly.FromDateTime(parsed), new TimeOnly(hour, minute), (day.Y + timeY) / 2));
        }

        anchors = anchors.OrderByDescending(a => a.Center).ToList();
        if (anchors.Count == 0) yield break;

        var gaps = anchors.Zip(anchors.Skip(1), (upper, lower) => upper.Center - lower.Center).Order().ToList();
        var halfGap = gaps.Count == 0 ? 12 : Math.Min(gaps[gaps.Count / 2] / 2, 20);

        for (var index = 0; index < anchors.Count; index++)
        {
            var anchor = anchors[index];
            var top = index == 0 ? anchor.Center + halfGap : (anchors[index - 1].Center + anchor.Center) / 2;
            var bottom = index == anchors.Count - 1 ? anchor.Center - halfGap : (anchor.Center + anchors[index + 1].Center) / 2;

            var band = tokens.Where(t => t.Y < top && t.Y >= bottom).ToList();

            string Column(double from, double to) => string.Join(' ', band
                .Where(t => t.Left >= from - Slack && t.Left < to - Slack)
                .OrderByDescending(t => t.Y).ThenBy(t => t.Left)
                .Select(t => t.Text)).Trim();

            var code = string.Concat(band
                .Where(t => t.Left >= columns.Booking - Slack && t.Left < columns.Pickup - Slack && CodePart().IsMatch(t.Text))
                .OrderByDescending(t => t.Y).ThenBy(t => t.Left)
                .Select(t => t.Text));
            var booking = BookingCode().Match(code);
            if (!booking.Success) continue;

            var currency = band
                .Where(t => t.Left >= columns.Currency - Slack && t.Left < columns.Amount - Slack)
                .Select(t => t.Text).FirstOrDefault(CurrencyCode().IsMatch);
            var amountText = band
                .Where(t => t.Left >= columns.Amount - Slack)
                .Select(t => t.Text).FirstOrDefault(Number().IsMatch);
            if (currency is null || amountText is null) continue;

            var amount = decimal.Parse(amountText.Replace(",", string.Empty), NumberStyles.Number, CultureInfo.InvariantCulture);
            if (amount <= 0m) continue;

            var region = Regions.GetValueOrDefault(currency);
            var occurredAt = new DateTimeOffset(anchor.Date.ToDateTime(anchor.Time), region.Offset);

            yield return new GrabRideDto(
                booking.Value,
                anchor.Date,
                occurredAt,
                Column(columns.Pickup, columns.Dropoff),
                Column(columns.Dropoff, columns.Fleet),
                Column(columns.Fleet, columns.Currency),
                currency,
                amount,
                region.Country);
        }
    }
}
