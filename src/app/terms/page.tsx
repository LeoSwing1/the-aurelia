import Link from "next/link";
import { pageMetadata } from "@/lib/seo";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";

export const metadata = pageMetadata({
  title: "Terms & Conditions and Privacy Policy",
  path: "/terms",
  description: "Reservation terms, payment conditions, communication consent and privacy information for The Aurelia Hotel & Resort.",
});

const UPDATED = "28 November 2026";

export default function TermsPage() {
  return <>
    <SiteHeader />
    <main id="main-content">
      <section className="page-hero">
        <span className="eyebrow light">TERMS &amp; PRIVACY</span>
        <h1>Clear terms,<br /><em>considered care.</em></h1>
        <p>How reservation requests, payments and your personal information are handled at The Aurelia Hotel &amp; Resort.</p>
      </section>

      <article className="legal-content">
        <p className="legal-updated">Last updated: {UPDATED}</p>
        <nav className="legal-toc" aria-label="On this page">
          <a href="#reservations">Reservations</a><a href="#payments">Payments</a><a href="#cancellations">Cancellations</a><a href="#stay">Your stay</a><a href="#communications">Communications</a><a href="#privacy">Privacy</a><a href="#contact">Contact</a>
        </nav>

        <h2 id="reservations">1. Reservation requests</h2>
        <ul>
          <li>Submitting the booking form sends a <strong>reservation request</strong>. It is not a confirmed booking.</li>
          <li>You receive a booking reference straight away. The hotel team then checks availability and contacts you with the approved price.</li>
          <li>Room categories, rates and availability shown on the website are indicative until the hotel confirms them.</li>
          <li>Please give accurate guest names, contact details, dates and guest numbers. Incorrect details may delay or prevent confirmation.</li>
        </ul>

        <h2 id="payments">2. Prices and payment</h2>
        <ul>
          <li>The approved price, including any applicable taxes, additional services or discounts, is shared with you before you pay.</li>
          <li>After approval, the rooms are held for <strong>24 hours</strong>. If payment is not completed within this time, the hold lapses and the rooms are released.</li>
          <li>Online payments are processed securely by Razorpay. The hotel does not see or store your card or UPI credentials.</li>
          <li>Your reservation is <strong>confirmed only after the payment is verified</strong>, and you will receive a confirmation by email.</li>
        </ul>

        <h2 id="cancellations">3. Cancellations, changes and refunds</h2>
        <ul>
          <li>The cancellation, change and refund conditions that apply to your stay are shared with you, together with the approved price, before you make any payment.</li>
          <li>To change or cancel a reservation, contact the hotel with your booking reference.</li>
          <li>Approved refunds are returned to the original payment method. Bank processing times may apply.</li>
        </ul>

        <h2 id="stay">4. Your stay</h2>
        <ul>
          <li>Each adult guest may be asked to show valid government-issued photo identification at check-in, as required for hotel registration in India.</li>
          <li>Check-in and check-out times, and any early check-in or late check-out, are subject to availability and confirmation by the hotel.</li>
          <li>Special requests are noted and accommodated wherever possible, but cannot be guaranteed.</li>
          <li>Guests are responsible for any damage to hotel property caused during their stay, and are expected to follow the hotel&apos;s house rules and safety instructions.</li>
        </ul>

        <h2 id="communications">5. Communications</h2>
        <ul>
          <li>By accepting these terms, you allow The Aurelia to contact you by email, phone/SMS or WhatsApp about your reservation request, payment, changes and stay arrangements.</li>
          <li>Accepting these terms does <strong>not</strong> sign you up for promotional messages. The hotel will only send offers or newsletters if you separately choose to receive them.</li>
        </ul>

        <h2 id="privacy">6. Privacy policy</h2>
        <h3>What we collect</h3>
        <p>Your name, email address, phone number, stay dates, guest numbers, any special requests you share, and payment status. Card and UPI details are handled by Razorpay, not by the hotel.</p>
        <h3>Why we use it</h3>
        <p>To process your reservation request, take payment, prepare for and manage your stay, meet legal registration requirements, and respond to your questions. After your stay we may email you once to ask for a review.</p>
        <h3>Who we share it with</h3>
        <p>We share data only with service providers that help us operate the website and your reservation: hosting and database services, the payment gateway and email or messaging providers. We share it with authorities only where the law requires. We never sell your personal data.</p>
        <h3>Cookies and analytics</h3>
        <p>Essential cookies keep the website working. Analytics and ads measurement load only if you choose <em>Accept analytics</em> in the cookie banner, and you can change that choice by clearing your browser&apos;s site data.</p>
        <h3>Retention and your rights</h3>
        <p>We keep reservation records for as long as needed to provide the service and to meet legal, tax and accounting obligations. You may ask to access, correct or delete your personal data, or withdraw consent, by contacting the hotel. Withdrawing consent does not affect any processing already carried out.</p>

        <h2 id="contact">7. Contact</h2>
        <p>For any question about these terms, your reservation or your personal data, please <Link href="/contact">contact The Aurelia</Link> and include your booking reference if you have one.</p>
        <p className="legal-note">These terms may be updated from time to time. The version in force when you submit your request applies to that request.</p>
      </article>
    </main>
    <SiteFooter />
  </>;
}
