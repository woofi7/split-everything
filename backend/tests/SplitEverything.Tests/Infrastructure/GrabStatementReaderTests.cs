using Shouldly;
using SplitEverything.Application.Common;
using SplitEverything.Infrastructure.Import;
using UglyToad.PdfPig.Core;
using UglyToad.PdfPig.Fonts.Standard14Fonts;
using UglyToad.PdfPig.Writer;

namespace SplitEverything.Tests.Infrastructure;

public class GrabStatementReaderTests
{
    internal static MemoryStream Statement(bool withHeader = true, bool withTotal = true, Action<PdfPageBuilder, PdfDocumentBuilder.AddedFont>? extra = null)
    {
        var builder = new PdfDocumentBuilder();
        var font = builder.AddStandard14Font(Standard14Font.Helvetica);
        var page = builder.AddPage(612, 842);

        void Text(string text, double x, double y) => page.AddText(text, 6, new PdfPoint(x, y), font);

        Text("Mini - Grab Center", 38, 775);
        Text("Yangon Myanmar", 38, 684);
        if (withTotal) Text("Total Trips: 3   Amount: THB 102.00, VND 177,520.00", 18, 717);

        if (withHeader)
        {
            Text("Date/Time", 19, 696);
            Text("Booking Code", 76, 696);
            Text("Pick-up Address", 146, 696);
            Text("Drop-off Address", 333, 696);
            Text("Fleet Type", 457, 696);
            Text("Currency", 512, 696);
            Text("Amount", 548, 696);
        }

        Text("25 Nov 2026,", 19, 676);
        Text("04:43PM", 19, 668);
        Text("A-", 76, 676);
        Text("A4GOV2WGWLP4AV", 76, 668);
        Text("DR.EMMY CLINIC", 146, 676);
        Text("Khotchasan Road", 146, 668);
        Text("Near Soi 5", 333, 672);
        Text("Standard Bike", 457, 672);
        Text("THB", 512, 672);
        Text("61.00", 548, 672);

        Text("20 Nov 2026,", 19, 636);
        Text("12:59AM", 19, 628);
        Text("A-A3RH8HHGX88PAV", 76, 632);
        Text("Leaf Hostel", 146, 632);
        Text("Museum", 333, 632);
        Text("Standard", 457, 636);
        Text("(JustGrab)", 457, 628);
        Text("THB", 512, 632);
        Text("41.00", 548, 632);

        Text("12 Nov 2026,", 19, 596);
        Text("05:53AM", 19, 588);
        Text("A-A2PBHIBW3B32AV", 76, 592);
        Text("Golden Time Hostel 3", 146, 592);
        Text("Noi Bai Airport", 333, 592);
        Text("Car", 457, 592);
        Text("VND", 512, 592);
        Text("177,520.00", 548, 592);

        Text("11 Nov 2026,", 19, 556);
        Text("noon", 19, 548);

        Text("10 Nov 2026,", 19, 516);
        Text("01:00PM", 19, 508);
        Text("NOT-A-CODE", 76, 512);
        Text("THB", 512, 512);
        Text("10.00", 548, 512);

        Text("09 Nov 2026,", 19, 476);
        Text("01:00PM", 19, 468);
        Text("A-AAAAAAAAAA", 76, 472);
        Text("THB", 512, 472);
        Text("0.00", 548, 472);

        extra?.Invoke(page, font);

        var second = builder.AddPage(612, 842);
        second.AddText("08 Nov 2026,", 6, new PdfPoint(19, 776), font);
        second.AddText("09:10PM", 6, new PdfPoint(19, 768), font);
        second.AddText("A-SECONDPAGE01", 6, new PdfPoint(76, 772), font);
        second.AddText("Pier", 6, new PdfPoint(146, 772), font);
        second.AddText("Market", 6, new PdfPoint(333, 772), font);
        second.AddText("GrabBike", 6, new PdfPoint(457, 772), font);
        second.AddText("MMK", 6, new PdfPoint(512, 772), font);
        second.AddText("5,000", 6, new PdfPoint(548, 772), font);

        return new MemoryStream(builder.Build());
    }

    [Fact]
    public void Reads_each_trip_with_its_code_places_fleet_amount_and_local_time()
    {
        var statement = GrabStatementReader.Read(Statement());

        statement.DeclaredTripCount.ShouldBe(3);
        string.Join(",", statement.Rides.Select(r => r.BookingCode)).ShouldBe("A-A4GOV2WGWLP4AV,A-A3RH8HHGX88PAV,A-A2PBHIBW3B32AV,A-SECONDPAGE01");

        var first = statement.Rides[0];
        first.Pickup.ShouldBe("DR.EMMY CLINIC Khotchasan Road");
        first.Dropoff.ShouldBe("Near Soi 5");
        first.FleetType.ShouldBe("Standard Bike");
        first.Currency.ShouldBe("THB");
        first.Amount.ShouldBe(61m);
        first.CountryCode.ShouldBe("TH");
        first.LocalDate.ShouldBe(new DateOnly(2026, 11, 25));
        first.OccurredAt.ShouldBe(new DateTimeOffset(2026, 11, 25, 16, 43, 0, TimeSpan.FromHours(7)));

        statement.Rides[1].OccurredAt.Hour.ShouldBe(0);
        statement.Rides[1].FleetType.ShouldBe("Standard (JustGrab)");
        statement.Rides[2].Amount.ShouldBe(177520m);
        statement.Rides[2].CountryCode.ShouldBe("VN");
        statement.Rides[3].OccurredAt.Offset.ShouldBe(new TimeSpan(6, 30, 0));
        statement.Rides[3].Amount.ShouldBe(5000m);
    }

    [Fact]
    public void Counts_a_trip_listed_twice_once()
    {
        var statement = GrabStatementReader.Read(Statement(extra: (page, font) =>
        {
            page.AddText("01 Nov 2026,", 6, new PdfPoint(19, 436), font);
            page.AddText("01:00PM", 6, new PdfPoint(19, 428), font);
            page.AddText("A-A2PBHIBW3B32AV", 6, new PdfPoint(76, 432), font);
            page.AddText("SGD", 6, new PdfPoint(512, 432), font);
            page.AddText("9.00", 6, new PdfPoint(548, 432), font);
        }));

        statement.Rides.Count(r => r.BookingCode == "A-A2PBHIBW3B32AV").ShouldBe(1);
    }

    [Fact]
    public void Says_how_many_trips_only_when_the_statement_does()
        => GrabStatementReader.Read(Statement(withTotal: false)).DeclaredTripCount.ShouldBeNull();

    [Fact]
    public void Refuses_a_pdf_with_no_table_of_trips()
        => Should.Throw<ValidationException>(() => GrabStatementReader.Read(Statement(withHeader: false)))
            .Message.ShouldContain("no table of trips");

    [Fact]
    public void Refuses_a_file_that_is_not_a_pdf()
        => Should.Throw<ValidationException>(() => GrabStatementReader.Read(new MemoryStream("not a pdf"u8.ToArray())))
            .Message.ShouldContain("could not be read as a PDF");

    [Fact]
    public void Turns_the_private_digits_of_the_statement_font_back_into_text()
    {
        GrabStatementReader.Normalize("").ShouldBe("21");
        GrabStatementReader.Normalize("").ShouldBe("1692.00");
        GrabStatementReader.Normalize("PM").ShouldBe("04:43PM");
        GrabStatementReader.Normalize("AB").ShouldBe("A,B");
        GrabStatementReader.Normalize(" xy ").ShouldBe("xy");
    }
}
