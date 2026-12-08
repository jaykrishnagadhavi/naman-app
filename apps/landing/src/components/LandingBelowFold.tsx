import React from 'react';
import {
  SectionBand,
  StoryPanel,
  EmpathyList,
  NumberedSteps,
  ModuleAccordion,
  CreatorCard,
  TestimonialCard,
  PricingCard,
  FaqAccordion,
  YouTubeVideoCard,
  PosterCard,
  ContentRail,
  JoinButton,
  Button,
  StickyCtaBar,
} from '@abrainoconscious/ui/landing';
import {
  getAppUrl,
  formatPaise,
  type CatalogItem,
  type LandingSectionsMap,
  type LandingTestimonialItem,
  type LandingFaqItem,
  type LandingSiteSettings,
} from '@abrainoconscious/shared/landing-public';
import { Calendar, BookOpen, ShieldCheck, Sparkles } from 'lucide-react';
import { StoryIllustration } from './StoryIllustrations';

export interface ChannelVideoWithId {
  url: string;
  videoId: string;
  title: string;
  duration?: string;
  thumbnail_url?: string | null;
}

export interface LandingBelowFoldProps {
  sections: LandingSectionsMap;
  siteSettings: LandingSiteSettings;
  railPrograms: CatalogItem[];
  planPrograms: CatalogItem[];
  validChannelVideos: ChannelVideoWithId[];
  testimonials: LandingTestimonialItem[];
  faqs: LandingFaqItem[];
  onJoin: (slug?: string) => void;
  onLogin: (slug?: string) => void;
  onNotifyProgram: (program: { id: string; title: string; slug: string }) => void;
  showStickyBar: boolean;
  primaryProgram: CatalogItem | null;
}

export const LandingBelowFold: React.FC<LandingBelowFoldProps> = ({
  sections,
  siteSettings,
  railPrograms,
  planPrograms,
  validChannelVideos,
  testimonials,
  faqs,
  onJoin,
  onLogin,
  onNotifyProgram,
  showStickyBar,
  primaryProgram,
}) => {
  return (
    <>
      {/* 5. BEFORE-AND-AFTER STORYTELLING BAND (Cream Paper #F7F4EB / #EFECE1 + 6 Original SVG Illustrations) */}
      <SectionBand id="story" variant="paper" className="border-b border-[#E0DBD0]">
        <div className="space-y-12">
          <div className="text-center space-y-2 max-w-2xl mx-auto">
            <span className="text-xs font-semibold uppercase tracking-wider text-amber-700">
              {sections.story_panels.eyebrow}
            </span>
            <h2 className="font-serif text-3xl sm:text-4xl font-bold text-[#142225]">
              {sections.story_panels.headline}
            </h2>
            {sections.story_panels.subheading && (
              <p className="text-sm text-[#3E5256]">{sections.story_panels.subheading}</p>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {sections.story_panels.panels.map((panel, idx) => (
              <StoryPanel
                key={`${panel.num}-${idx}`}
                number={panel.num}
                pillar={panel.pillar}
                title={panel.title}
                beforeText={panel.beforeText}
                afterText={panel.afterText}
                illustrationSvg={<StoryIllustration name={panel.illustration} index={idx} />}
              />
            ))}
          </div>
        </div>
      </SectionBand>

      {/* 6. "LET'S TALK ABOUT YOU" EMPATHY BAND (Cream Paper) */}
      {sections.empathy_questions.items.length > 0 && (
        <SectionBand variant="paper" className="border-b border-[#E0DBD0] pt-4 sm:pt-6">
          <EmpathyList
            heading={sections.empathy_questions.heading}
            subheading={sections.empathy_questions.subheading}
            ctaLabel={sections.empathy_questions.cta_label}
            items={sections.empathy_questions.items}
            onCtaClick={() => {
              document.getElementById('programs')?.scrollIntoView({ behavior: 'smooth' });
            }}
          />
        </SectionBand>
      )}

      {/* 7. FEATURED & TRENDING CATALOG RAIL (Live DB Programs Only) */}
      {railPrograms.length > 0 && (
        <section id="programs" data-nav-surface="dark" className="scroll-mt-20 py-16 border-b border-[var(--color-border,#1A373E)]">
          <div className="max-w-7xl mx-auto">
            <ContentRail
              title="Featured Cohorts & Courses"
              subtitle="Live interactive challenges and structured courses guided directly by Naman"
              action={
                <a
                  href={getAppUrl('/explore')}
                  className="rounded-lg border border-[var(--color-border,#1A373E)] px-3 py-1.5 text-xs font-semibold text-amber-400 hover:border-amber-500 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                >
                  Browse Full Library &rarr;
                </a>
              }
            >
              {railPrograms.map((item, idx) => (
                <PosterCard
                  key={item.id}
                  id={item.id}
                  title={item.title}
                  category={item.category}
                  coverImage={item.poster_image_url || item.thumbnail_url || undefined}
                  coverSrcset={item.poster_srcset || item.thumbnail_srcset || null}
                  rankNumber={item.is_trending_pinned || item.rank ? idx + 1 : undefined}
                  lessonCount={item.total_lessons || item.total_sessions || undefined}
                  pricePaise={item.price_paise}
                  compareAtPricePaise={item.compare_at_price_paise ?? undefined}
                  aspectRatio="2:3"
                  onPreview={() => {
                    window.location.href = getAppUrl(`/programs/${item.slug}`);
                  }}
                  onSelect={() => {
                    window.location.href = getAppUrl(`/signup?program=${encodeURIComponent(item.slug)}`);
                  }}
                />
              ))}
            </ContentRail>
          </div>
        </section>
      )}

      {/* 8. HOW IT WORKS 4 STEPS */}
      <SectionBand id="how-it-works" variant="dark" className="border-b border-[var(--color-border,#1A373E)] bg-[var(--color-surface-1,#081619)]">
        <div className="space-y-10">
          <div className="text-center space-y-2 max-w-2xl mx-auto">
            <span className="text-xs font-semibold uppercase tracking-wider text-amber-500">
              {sections.how_it_works.eyebrow}
            </span>
            <h2 className="font-serif text-3xl sm:text-4xl font-bold text-[var(--color-text-title,#F8FAFA)]">
              {sections.how_it_works.headline}
            </h2>
            {sections.how_it_works.subheading && (
              <p className="text-sm text-[var(--color-text-muted,#8D9FA4)]">
                {sections.how_it_works.subheading}
              </p>
            )}
          </div>

          <NumberedSteps steps={sections.how_it_works.steps} />
        </div>
      </SectionBand>

      {/* 9. WHAT'S INCLUDED (3 Features + Expandable Curriculum Blueprint) */}
      <SectionBand variant="dark" className="border-b border-[var(--color-border,#1A373E)]">
        <div className="space-y-12">
          <div className="text-center space-y-2 max-w-2xl mx-auto">
            <span className="text-xs font-semibold uppercase tracking-wider text-amber-500">
              {sections.whats_included.eyebrow}
            </span>
            <h2 className="font-serif text-3xl sm:text-4xl font-bold text-[var(--color-text-title,#F8FAFA)]">
              {sections.whats_included.headline}
            </h2>
            {sections.whats_included.subheading && (
              <p className="text-sm text-[var(--color-text-muted,#8D9FA4)]">
                {sections.whats_included.subheading}
              </p>
            )}
          </div>

          {sections.whats_included.highlights.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {sections.whats_included.highlights.map((hl, i) => {
                const IconComp = i === 0 ? Calendar : i === 1 ? BookOpen : ShieldCheck;
                return (
                  <div
                    key={i}
                    className="rounded-2xl border border-[var(--color-border,#1A373E)] bg-[var(--color-surface-2,#0E2024)] p-6 space-y-2.5"
                  >
                    <IconComp className="h-7 w-7 text-amber-500" />
                    <h3 className="font-serif text-base font-bold text-[var(--color-text-title,white)]">
                      {hl.title}
                    </h3>
                    <p className="text-xs text-[var(--color-text-muted,#8D9FA4)] leading-relaxed">
                      {hl.description}
                    </p>
                  </div>
                );
              })}
            </div>
          )}

          {sections.whats_included.modules.length > 0 && (
            <div className="pt-2 space-y-6 max-w-4xl mx-auto">
              <div className="text-center space-y-1">
                <h3 className="font-serif text-2xl font-bold text-[var(--color-text-title,#F8FAFA)]">
                  {sections.whats_included.featured_title}
                </h3>
                {sections.whats_included.featured_description && (
                  <p className="text-xs text-[var(--color-text-muted,#8D9FA4)]">
                    {sections.whats_included.featured_description}
                  </p>
                )}
              </div>

              <ModuleAccordion modules={sections.whats_included.modules} />
            </div>
          )}
        </div>
      </SectionBand>

      {/* 10. FROM THE CHANNEL (Privacy-enhanced youtube-nocookie click-to-load embeds; HIDDEN if unconfigured) */}
      {validChannelVideos.length > 0 && (
        <SectionBand id="channel" variant="dark" className="border-b border-[var(--color-border,#1A373E)] bg-[var(--color-surface-1,#081619)]">
          <div className="space-y-10">
            <div className="text-center space-y-2 max-w-2xl mx-auto">
              <span className="text-xs font-semibold uppercase tracking-wider text-amber-500">
                {sections.channel.eyebrow}
              </span>
              <h2 className="font-serif text-3xl sm:text-4xl font-bold text-[var(--color-text-title,#F8FAFA)]">
                {sections.channel.headline}
              </h2>
              {sections.channel.subheading && (
                <p className="text-sm text-[var(--color-text-muted,#8D9FA4)]">
                  {sections.channel.subheading}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {validChannelVideos.map((video, idx) => (
                <YouTubeVideoCard
                  key={`${video.videoId}-${idx}`}
                  videoId={video.videoId}
                  title={video.title}
                  duration={video.duration || undefined}
                  thumbnailUrl={video.thumbnail_url || undefined}
                />
              ))}
            </div>
          </div>
        </SectionBand>
      )}

      {/* 11. CREATOR BIO + EVOLUTION TIMELINE */}
      <SectionBand id="creator" variant="dark" className="border-b border-[var(--color-border,#1A373E)]">
        <div className="space-y-12">
          <CreatorCard
            name={sections.creator_bio.name}
            roleTitle={sections.creator_bio.title}
            headline={sections.creator_bio.headline}
            bio={sections.creator_bio.bio}
            portraitUrl={sections.creator_bio.portrait_url || undefined}
            portraitAlt={sections.creator_bio.portrait_alt}
            credentials={sections.creator_bio.credentials}
            subscriberCount={siteSettings.channel_subscriber_count}
            youtubeLink={sections.creator_bio.youtube_url || siteSettings.social_links?.youtube}
            instagramLink={sections.creator_bio.instagram_url || siteSettings.social_links?.instagram}
            podcastLink={sections.creator_bio.podcast_url}
          />

          {sections.creator_bio.timeline.length > 0 && (
            <div className="max-w-3xl mx-auto space-y-4">
              <h3 className="font-serif text-xl font-bold text-[var(--color-text-title,#F8FAFA)] text-center">
                How ABrainoConscious Evolved
              </h3>
              <div className="space-y-3">
                {sections.creator_bio.timeline.map((item, idx) => (
                  <div
                    key={idx}
                    className="flex flex-col sm:flex-row sm:items-center gap-3 rounded-xl border border-[var(--color-border,#1A373E)] bg-[var(--color-surface-2,#0E2024)] p-4 text-xs"
                  >
                    <span className="shrink-0 font-bold text-amber-500 min-w-[110px]">{item.year}</span>
                    <div>
                      <p className="font-semibold text-[var(--color-text-title,white)]">{item.milestone}</p>
                      <p className="text-[var(--color-text-muted,#8D9FA4)] mt-0.5">{item.detail}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </SectionBand>

      {/* 12. REAL PUBLISHED NON-SAMPLE TESTIMONIALS (Hidden entirely if empty) */}
      {testimonials.length > 0 && (
        <SectionBand id="testimonials" variant="dark" className="border-b border-[var(--color-border,#1A373E)] bg-[var(--color-surface-1,#081619)]">
          <div className="space-y-10">
            <div className="text-center space-y-2 max-w-2xl mx-auto">
              <span className="text-xs font-semibold uppercase tracking-wider text-amber-500">
                Real Student Voices
              </span>
              <h2 className="font-serif text-3xl sm:text-4xl font-bold text-[var(--color-text-title,#F8FAFA)]">
                Experiences From Our Learners
              </h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {testimonials.map((t) => (
                <TestimonialCard
                  key={t.id}
                  item={{
                    id: t.id,
                    name: t.name,
                    role: t.role_or_city,
                    quote: t.quote,
                    imageUrl: t.image_path,
                    isSample: t.is_sample,
                  }}
                />
              ))}
            </div>
          </div>
        </SectionBand>
      )}

      {/* 13. PLANS & PROGRAMS (Live from DB; Payments On Hold waitlist for paid, direct start for free) */}
      <SectionBand id="plans" variant="dark" className="border-b border-[var(--color-border,#1A373E)]">
        <div className="space-y-12">
          <div className="text-center space-y-2 max-w-2xl mx-auto">
            <span className="text-xs font-semibold uppercase tracking-wider text-amber-500">
              {sections.plans_copy.eyebrow}
            </span>
            <h2 className="font-serif text-3xl sm:text-4xl font-bold text-[var(--color-text-title,#F8FAFA)]">
              {sections.plans_copy.headline}
            </h2>
            {sections.plans_copy.subheading && (
              <p className="text-sm text-[var(--color-text-muted,#8D9FA4)]">
                {sections.plans_copy.subheading}
              </p>
            )}
          </div>

          {planPrograms.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8 max-w-6xl mx-auto items-stretch">
              {planPrograms.map((prog) => {
                const isFree = prog.price_paise === 0;
                const features =
                  Array.isArray(prog.what_you_will_learn) && prog.what_you_will_learn.length > 0
                    ? prog.what_you_will_learn.slice(0, 5)
                    : [prog.short_description];

                return (
                  <PricingCard
                    key={prog.id}
                    title={prog.title}
                    ribbon={prog.is_featured ? 'Featured' : prog.type === 'challenge' ? 'Live Cohort' : 'Course'}
                    description={prog.short_description}
                    pricePaise={prog.price_paise}
                    compareAtPricePaise={prog.compare_at_price_paise ?? undefined}
                    isFeatured={Boolean(prog.is_featured)}
                    features={features}
                    pricingSubtitle={isFree ? 'Free open access' : 'Online checkout opening soon'}
                    ctaText={isFree ? sections.plans_copy.free_cta_label : sections.plans_copy.paid_cta_label}
                    onJoin={() => {
                      if (isFree) {
                        onJoin(prog.slug);
                      } else {
                        onNotifyProgram({ id: prog.id, title: prog.title, slug: prog.slug });
                      }
                    }}
                  />
                );
              })}
            </div>
          ) : (
            <div className="max-w-2xl mx-auto rounded-2xl border border-[var(--color-border,#1A373E)] bg-[var(--color-surface-1,#081619)] p-8 text-center space-y-4">
              <h3 className="font-serif text-xl font-bold text-[var(--color-text-title,white)]">
                Upcoming Cohorts & Courses Opening Soon
              </h3>
              <p className="text-xs text-[var(--color-text-muted,#8D9FA4)] leading-relaxed">
                Sign in with Google now to reserve your student profile, explore upcoming releases, and be ready on launch day.
              </p>
              <Button variant="primary" onClick={() => onJoin()}>
                Continue With Google
              </Button>
            </div>
          )}

          {sections.plans_copy.guarantee_body && (
            <div className="max-w-3xl mx-auto rounded-2xl border border-[var(--color-border,#1A373E)] bg-[var(--color-surface-1,#081619)] p-5 text-center space-y-1.5">
              <p className="text-xs font-bold text-amber-500 uppercase tracking-wider">
                {sections.plans_copy.guarantee_title}
              </p>
              <p className="text-xs text-[var(--color-text-muted,#8D9FA4)] leading-relaxed">
                {sections.plans_copy.guarantee_body}
              </p>
            </div>
          )}
        </div>
      </SectionBand>

      {/* 14. FAQ ACCORDION & FINAL CLOSING CTA */}
      {faqs.length > 0 && (
        <section id="faq" data-nav-surface="dark" className="scroll-mt-20 py-20 bg-[var(--color-bg-base,#040C0E)] border-b border-[var(--color-border,#1A373E)]">
          <div className="max-w-3xl mx-auto px-4 sm:px-6 space-y-8">
            <div className="text-center space-y-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-amber-500">
                Got Questions?
              </span>
              <h2 className="font-serif text-3xl sm:text-4xl font-bold text-[var(--color-text-title,#F8FAFA)]">
                Frequently Asked Questions
              </h2>
            </div>

            <FaqAccordion items={faqs.map((f) => ({ question: f.question, answer: f.answer }))} />
          </div>
        </section>
      )}

      <section className="py-20 bg-gradient-to-b from-[var(--color-surface-1,#081619)] to-[var(--color-bg-base,#040C0E)] text-center">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 space-y-6">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/20 text-amber-500 mx-auto">
            <Sparkles className="h-6 w-6" />
          </div>
          <h2 className="font-serif text-3xl sm:text-5xl font-bold text-[var(--color-text-title,#F8FAFA)] leading-tight">
            {sections.footer.final_cta_headline}
          </h2>
          <p className="text-base text-[var(--color-text-muted,#8D9FA4)] max-w-xl mx-auto">
            {sections.footer.final_cta_subhead}
          </p>
          <div className="pt-2">
            <JoinButton
              onJoin={() => onJoin()}
              onLogin={() => onLogin()}
              label={sections.hero.primary_cta}
              size="xl"
            />
          </div>
        </div>
      </section>

      {showStickyBar && (
        <StickyCtaBar
          title={primaryProgram ? primaryProgram.title : siteSettings.brand_name}
          pricePaise={primaryProgram?.price_paise}
          subtitle={
            primaryProgram?.price_paise
              ? `${formatPaise(primaryProgram.price_paise)} • Opening soon`
              : 'Free courses open • Sign in with Google'
          }
          ctaLabel={sections.hero.primary_cta}
          onJoin={() => onJoin()}
        />
      )}
    </>
  );
};
